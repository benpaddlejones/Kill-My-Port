import { descendantsOf } from './ownership';
import { checkApp, checkProcess, protectedPids, type SafetyContext } from './safety';
import type { ProcessIdentity, ProcessInfo, Snapshot } from './types';

export interface StopDeps {
  /** A full, fresh snapshot of /proc. */
  scan(): Promise<Snapshot>;
  /** Reads a single process, or undefined if it has gone. */
  readProcess(pid: number): Promise<ProcessInfo | undefined>;
  /** Builds the safety context for a snapshot (terminals, own PID, UID, settings). */
  context(snapshot: Snapshot): SafetyContext;
  /** Sends a signal; throws like process.kill. */
  kill(pid: number, signal: NodeJS.Signals): void;
  sleep(ms: number): Promise<void>;
  gracePeriodMs: number;
  log?(message: string): void;
}

export interface StopResult {
  ok: boolean;
  /** Processes that received SIGTERM. */
  terminated: number[];
  /** Processes that needed SIGKILL. */
  forced: number[];
  /** Processes that could not be stopped. */
  survivors: number[];
  /** Ports the app held that are still listening afterwards. */
  portsStillInUse: number[];
  /** Why the stop was refused, when it was. */
  refusedReason?: string;
}

const POLL_MS = 100;

async function isAlive(target: ProcessIdentity, deps: StopDeps): Promise<boolean> {
  const proc = await deps.readProcess(target.pid);
  // A zombie has exited; it only waits for its parent to collect it.
  return proc !== undefined && proc.startTime === target.startTime && proc.state !== 'Z';
}

async function aliveOf(targets: ProcessIdentity[], deps: StopDeps): Promise<ProcessIdentity[]> {
  const flags = await Promise.all(targets.map((t) => isAlive(t, deps)));
  return targets.filter((_, i) => flags[i]);
}

async function waitForExit(targets: ProcessIdentity[], ms: number, deps: StopDeps): Promise<ProcessIdentity[]> {
  let remaining = await aliveOf(targets, deps);
  for (let waited = 0; remaining.length > 0 && waited < ms; waited += POLL_MS) {
    await deps.sleep(POLL_MS);
    remaining = await aliveOf(remaining, deps);
  }
  return remaining;
}

/** Sends a signal, ignoring processes that have already gone. Returns false on any other error. */
function send(pid: number, signal: NodeJS.Signals, deps: StopDeps): boolean {
  try {
    deps.kill(pid, signal);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
      return true;
    }
    deps.log?.(`${signal} to ${pid} failed: ${(err as Error).message}`);
    return false;
  }
}

/** The root and every process below it, each checked against the per-process rules. */
function collectTree(root: ProcessIdentity, snapshot: Snapshot, ctx: SafetyContext): ProcessIdentity[] {
  const protectedSet = protectedPids(ctx);
  const pids = [root.pid, ...descendantsOf(snapshot, root.pid)];
  const result: ProcessIdentity[] = [];
  for (const pid of pids) {
    const proc = snapshot.processes.get(pid);
    if (!proc) {
      continue;
    }
    const identity = pid === root.pid ? root : { pid, startTime: proc.startTime };
    if (checkProcess(identity, ctx, protectedSet).allowed) {
      result.push(identity);
    }
  }
  return result;
}

/**
 * Stops an app and everything below it: safety check, SIGTERM, wait, re-check, SIGKILL,
 * then confirm that its ports are free.
 */
export async function stopApp(root: ProcessIdentity, ports: number[], deps: StopDeps): Promise<StopResult> {
  const empty = { terminated: [], forced: [], survivors: [], portsStillInUse: [] };

  // 1. All six rules on the app root, against a fresh snapshot.
  const snapshot = await deps.scan();
  const ctx = deps.context(snapshot);
  const verdict = checkApp(root, ctx);
  if (!verdict.allowed) {
    return { ok: false, ...empty, refusedReason: verdict.reason };
  }

  // 2. The root and every process below it, so supervisors like nodemon cannot restart the app.
  const tree = collectTree(root, snapshot, ctx);

  // 3. SIGTERM to all of them at once, then wait for the grace period.
  const terminated = tree.filter((t) => send(t.pid, 'SIGTERM', deps)).map((t) => t.pid);
  deps.log?.(`SIGTERM sent to ${terminated.join(', ')}`);
  let remaining = await waitForExit(tree, deps.gracePeriodMs, deps);

  // 4. Re-check whatever is left (plus anything it spawned meanwhile), then SIGKILL.
  const forced: number[] = [];
  if (remaining.length > 0) {
    const fresh = await deps.scan();
    const freshCtx = deps.context(fresh);
    const protectedSet = protectedPids(freshCtx);
    const candidates = new Map<number, ProcessIdentity>();
    for (const r of remaining) {
      candidates.set(r.pid, r);
      for (const pid of descendantsOf(fresh, r.pid)) {
        const p = fresh.processes.get(pid);
        if (p) {
          candidates.set(pid, { pid, startTime: p.startTime });
        }
      }
    }
    const killable = [...candidates.values()].filter((c) => checkProcess(c, freshCtx, protectedSet).allowed);
    for (const target of killable) {
      if (send(target.pid, 'SIGKILL', deps)) {
        forced.push(target.pid);
      }
    }
    deps.log?.(`SIGKILL sent to ${forced.join(', ') || 'nothing'}`);
    remaining = await waitForExit(killable, 1000, deps);
  }

  // 5. Confirm the ports are free; give the kernel a moment to release them.
  let portsStillInUse = ports;
  for (let waited = 0; waited <= 1000; waited += 200) {
    const after = await deps.scan();
    const listening = new Set(after.listeners.map((l) => l.port));
    portsStillInUse = ports.filter((p) => listening.has(p));
    if (portsStillInUse.length === 0) {
      break;
    }
    await deps.sleep(200);
  }

  const survivors = remaining.map((r) => r.pid);
  return {
    ok: survivors.length === 0 && portsStillInUse.length === 0,
    terminated,
    forced,
    survivors,
    portsStillInUse,
  };
}
