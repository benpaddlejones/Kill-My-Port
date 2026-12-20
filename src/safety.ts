import { ancestorsOf, descendantsOf, findAppRoot, isShell } from './ownership';
import type { ProcessIdentity, Snapshot, TerminalRef, Verdict } from './types';

/**
 * Everything the safety rules need. The rules are an allowlist: anything that cannot be proven
 * to come from one of the user's terminals is refused.
 */
export interface SafetyContext {
  snapshot: Snapshot;
  terminals: TerminalRef[];
  /** The extension host's own process ID (process.pid). */
  selfPid: number;
  /** The current user's ID (process.getuid()). */
  uid: number;
  protectedPorts: readonly number[];
}

const allow: Verdict = { allowed: true };

/**
 * Builds a refusal.
 *
 * @param reason Why the process must not be stopped.
 * @return A verdict that is not allowed.
 */
const refuse = (reason: string): Verdict => ({ allowed: false, reason });

/**
 * Lists the processes that must never be signalled: process 1, the extension host and all of its parents.
 *
 * @param ctx The safety context.
 * @return The protected process IDs.
 */
export function protectedPids(ctx: SafetyContext): Set<number> {
  const set = ancestorsOf(ctx.snapshot, ctx.selfPid);
  set.add(ctx.selfPid);
  set.add(1);
  set.add(0);
  return set;
}

/**
 * Applies the rules that cover every process before it is signalled: never our own ancestors (3), same PID and start time (5), and owned by this user (6).
 *
 * @param target The process and its start time as first seen.
 * @param ctx The safety context.
 * @param protectedSet The protected process IDs; computed when omitted.
 * @return Allowed, or refused with a reason.
 */
export function checkProcess(target: ProcessIdentity, ctx: SafetyContext, protectedSet = protectedPids(ctx)): Verdict {
  if (!Number.isInteger(target.pid) || target.pid <= 1) {
    return refuse(`process ${target.pid} is never stopped`);
  }
  if (protectedSet.has(target.pid)) {
    return refuse(`process ${target.pid} is part of VS Code or the system`);
  }
  const proc = ctx.snapshot.processes.get(target.pid);
  if (!proc) {
    return refuse(`process ${target.pid} is no longer running`);
  }
  if (proc.startTime !== target.startTime) {
    return refuse(`process ${target.pid} was replaced by a different process`);
  }
  if (proc.uid !== ctx.uid) {
    return refuse(`process ${target.pid} belongs to another user`);
  }
  return allow;
}

/**
 * Applies all six rules, and protected ports, to an app root.
 *
 * The rules are an allowlist: anything that cannot be proven to come from one of the user's terminals is refused.
 *
 * @param root The app root and its start time as first seen.
 * @param ctx The safety context.
 * @return Allowed, or refused with a reason.
 */
export function checkApp(root: ProcessIdentity, ctx: SafetyContext): Verdict {
  const protectedSet = protectedPids(ctx);
  const basic = checkProcess(root, ctx, protectedSet);
  if (!basic.allowed) {
    return basic;
  }

  // Rule 2: never stop a terminal's shell.
  const terminal = ctx.terminals.find((t) => t.pid === root.pid);
  const rootProc = ctx.snapshot.processes.get(root.pid)!;
  if (terminal && isShell(rootProc)) {
    return refuse(`process ${root.pid} is the shell of terminal "${terminal.name}"`);
  }

  // Rule 1: the parent chain must lead to a terminal in this window, with this process as the app root.
  const owner = findAppRoot(ctx.snapshot, root.pid, new Map(ctx.terminals.map((t) => [t.pid, t])));
  if (!owner || owner.rootPid !== root.pid) {
    return refuse('not started from a terminal in this window');
  }

  // Rule 3 for the whole tree: nothing we would signal may be one of our ancestors.
  const tree = [root.pid, ...descendantsOf(ctx.snapshot, root.pid)];
  if (tree.some((pid) => protectedSet.has(pid))) {
    return refuse('the app contains a VS Code or system process');
  }

  // Rule 4: something in the tree must be listening (not merely connected).
  const treeSet = new Set(tree);
  const ports = ctx.snapshot.listeners.filter((l) => l.pids.some((p) => treeSet.has(p))).map((l) => l.port);
  if (ports.length === 0) {
    return refuse('not listening on any port');
  }

  const blocked = ports.filter((p) => ctx.protectedPorts.includes(p));
  if (blocked.length > 0) {
    return refuse(`port ${blocked[0]} is in killMyPort.protectedPorts`);
  }

  return allow;
}
