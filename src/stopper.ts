import { descendantsOf } from './ownership';
import { checkApp, checkProcess, protectedPids, type SafetyContext } from './safety';
import type { ProcessIdentity, ProcessInfo, Snapshot } from './types';

export interface StopDeps {
  /**
   * Takes a full, fresh snapshot of /proc.
   *
   * @return The processes and listeners at this moment.
   */
  scan(): Promise<Snapshot>;
  /**
   * Reads a single process.
   *
   * @param pid The process to read.
   * @return The process, or undefined when it has gone.
   */
  readProcess(pid: number): Promise<ProcessInfo | undefined>;
  /**
   * Builds the safety context for a snapshot: terminals, own PID, user ID and settings.
   *
   * @param snapshot The snapshot to check against.
   * @return The context for the safety rules.
   */
  context(snapshot: Snapshot): SafetyContext;
  /**
   * Sends a signal. Throws like `process.kill`.
   *
   * @param pid The process to signal.
   * @param signal The signal to send.
   */
  kill(pid: number, signal: NodeJS.Signals): void;
  /**
   * Waits for a time.
   *
   * @param ms Milliseconds to wait.
   * @return A promise that resolves after the wait.
   */
  sleep(ms: number): Promise<void>;
  gracePeriodMs: number;
  /**
   * Records what was done.
   *
   * @param message The text to log.
   */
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

/**
 * Tells whether a process is still running. A zombie has exited, so it does not count.
 *
 * @param target The process and its start time as first seen.
 * @param deps Access to /proc.
 * @return True when the same process is still running.
 */
async function isAlive(target: ProcessIdentity, deps: StopDeps): Promise<boolean> {
  const proc = await deps.readProcess(target.pid);
  // A zombie has exited; it only waits for its parent to collect it.
  return proc !== undefined && proc.startTime === target.startTime && proc.state !== 'Z';
}

/**
 * Filters a list down to the processes that are still running.
 *
 * @param targets The processes to check.
 * @param deps Access to /proc.
 * @return The processes that are still running.
 */
async function aliveOf(targets: ProcessIdentity[], deps: StopDeps): Promise<ProcessIdentity[]> {
  const flags = await Promise.all(targets.map((t) => isAlive(t, deps)));
  return targets.filter((_, i) => flags[i]);
}

/**
 * Waits until the processes have exited or the time is up.
 *
 * @param targets The processes to wait for.
 * @param ms The longest time to wait, in milliseconds.
 * @param deps Access to /proc and the clock.
 * @return The processes that are still running.
 */
async function waitForExit(targets: ProcessIdentity[], ms: number, deps: StopDeps): Promise<ProcessIdentity[]> {
  let remaining = await aliveOf(targets, deps);
  for (let waited = 0; remaining.length > 0 && waited < ms; waited += POLL_MS) {
    await deps.sleep(POLL_MS);
    remaining = await aliveOf(remaining, deps);
  }
  return remaining;
}

/**
 * Sends a signal, ignoring processes that have already gone.
 *
 * @param pid The process to signal.
 * @param signal The signal to send.
 * @param deps Access to `kill` and the log.
 * @return False when the signal failed for any reason other than the process being gone.
 */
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

/**
 * Collects the root and every process below it, keeping each one that passes the per-process rules.
 *
 * @param root The app root and its start time as first seen.
 * @param snapshot The processes to search.
 * @param ctx The safety context.
 * @return The processes that may be signalled.
 */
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
 * Stops an app and everything below it.
 *
 * Runs the safety check, sends SIGTERM, waits for the grace period, checks again, sends SIGKILL to what is left, then confirms that the ports are free. Stopping only the listener would let a supervisor such as nodemon start it again, so the whole tree is stopped.
 *
 * @param root The app root and its start time as first seen.
 * @param ports The ports the app held, which must be free afterwards.
 * @param deps Access to /proc, signals, the clock and the safety context.
 * @return Which processes were signalled, which survived, which ports are still in use, and why the stop was refused, if it was.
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
