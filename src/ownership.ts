import type { App, ProcessInfo, Snapshot, TerminalRef } from './types';

const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'fish', 'ksh', 'mksh', 'tcsh', 'csh', 'ash', 'pwsh', 'nu', 'xonsh', 'elvish']);

/** Maximum parent-walk length; guards against cycles in a torn snapshot. */
const MAX_DEPTH = 256;

/**
 * Returns the last part of a path.
 *
 * @param path A path such as `/usr/bin/node`.
 * @return The final segment, such as `node`.
 */
function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * Tells whether a process is a shell such as bash or zsh.
 *
 * @param proc The process to test.
 * @return True when the program name is a known shell.
 */
export function isShell(proc: ProcessInfo): boolean {
  const argv0 = basename(proc.cmdline[0] ?? '').replace(/^-/, '');
  return SHELLS.has(argv0) || SHELLS.has(proc.comm.replace(/^-/, ''));
}

/**
 * Builds a readable command line for display.
 *
 * @param proc The process to describe.
 * @return The command and its arguments, or the kernel name in brackets when there are none.
 */
export function commandLabel(proc: ProcessInfo): string {
  if (proc.cmdline.length === 0) {
    return `[${proc.comm}]`;
  }
  const [first, ...rest] = proc.cmdline;
  return [basename(first), ...rest].join(' ');
}

export interface AppRoot {
  terminal: TerminalRef;
  rootPid: number;
  rootIsTerminalProcess: boolean;
}

/**
 * Walks up the parents of a process until it reaches a terminal's process.
 *
 * The app root is the process directly below the terminal's shell, or the terminal process itself when that is not a shell, as for a task that runs the app directly. The shell itself is never an app root.
 *
 * @param snapshot The processes to walk.
 * @param pid The process to start from, usually the one holding the socket.
 * @param terminalsByPid The open terminals, keyed by their process ID.
 * @return The terminal and app root, or undefined when the walk never reaches a terminal.
 */
export function findAppRoot(snapshot: Snapshot, pid: number, terminalsByPid: Map<number, TerminalRef>): AppRoot | undefined {
  let child: number | undefined;
  let cur = pid;
  const seen = new Set<number>();
  for (let depth = 0; depth < MAX_DEPTH && cur > 0 && !seen.has(cur); depth++) {
    seen.add(cur);
    const proc = snapshot.processes.get(cur);
    if (!proc) {
      return undefined;
    }
    const terminal = terminalsByPid.get(cur);
    if (terminal) {
      if (!isShell(proc)) {
        return { terminal, rootPid: cur, rootIsTerminalProcess: true };
      }
      if (child === undefined) {
        return undefined; // never treat the shell itself as an app
      }
      return { terminal, rootPid: child, rootIsTerminalProcess: false };
    }
    child = cur;
    cur = proc.ppid;
  }
  return undefined;
}

/**
 * Lists every process below a process, parents before children.
 *
 * @param snapshot The processes to search.
 * @param pid The process whose children are wanted; it is not included.
 * @return The process IDs of all descendants.
 */
export function descendantsOf(snapshot: Snapshot, pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const p of snapshot.processes.values()) {
    const list = children.get(p.ppid) ?? [];
    list.push(p.pid);
    children.set(p.ppid, list);
  }
  const result: number[] = [];
  const queue = [...(children.get(pid) ?? [])];
  const seen = new Set<number>([pid]);
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next)) {
      continue;
    }
    seen.add(next);
    result.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return result;
}

/**
 * Lists a process and all of its parents, up to and including process 1.
 *
 * @param snapshot The processes to walk.
 * @param pid The process to start from.
 * @return The process IDs of the process and its ancestors.
 */
export function ancestorsOf(snapshot: Snapshot, pid: number): Set<number> {
  const result = new Set<number>();
  let cur = pid;
  for (let depth = 0; depth < MAX_DEPTH && cur > 0 && !result.has(cur); depth++) {
    result.add(cur);
    const proc = snapshot.processes.get(cur);
    if (!proc) {
      break;
    }
    cur = proc.ppid;
  }
  return result;
}

/**
 * Picks the master process when several share a socket: the one whose parent is not in the set.
 *
 * @param snapshot The processes to look in.
 * @param pids The processes that hold the socket.
 * @return The process ID of the topmost process.
 */
function topmost(snapshot: Snapshot, pids: number[]): number {
  const set = new Set(pids);
  return pids.find((p) => !set.has(snapshot.processes.get(p)?.ppid ?? -1)) ?? pids[0];
}

/**
 * Groups listening sockets into apps.
 *
 * Linked apps trace back to a terminal. Everything else, such as closed terminals, tmux, containers and other users, is returned with `linked` set to false.
 *
 * @param snapshot The processes and listeners to group.
 * @param terminals The terminals open in this window.
 * @return The apps, sorted by their lowest port.
 */
export function findApps(snapshot: Snapshot, terminals: TerminalRef[]): App[] {
  const terminalsByPid = new Map(terminals.map((t) => [t.pid, t]));
  const apps = new Map<string, App>();

  /**
   * Adds a port and its owners to an app, creating the app on first use.
   *
   * @param key The app key.
   * @param init Creates the app when the key is new.
   * @param port The port to add.
   * @param pids The processes that hold the socket.
   */
  const add = (key: string, init: () => App, port: number, pids: number[]) => {
    let app = apps.get(key);
    if (!app) {
      app = init();
      apps.set(key, app);
    }
    if (!app.ports.includes(port)) {
      app.ports.push(port);
    }
    for (const p of pids) {
      if (!app.listenerPids.includes(p)) {
        app.listenerPids.push(p);
      }
    }
  };

  for (const listener of snapshot.listeners) {
    if (listener.pids.length === 0) {
      const key = `port:${listener.port}`;
      add(key, () => ({ key, rootIsTerminalProcess: false, ports: [], listenerPids: [], linked: false }), listener.port, []);
      continue;
    }

    let owner: AppRoot | undefined;
    for (const pid of listener.pids) {
      owner = findAppRoot(snapshot, pid, terminalsByPid);
      if (owner) {
        break;
      }
    }

    const rootPid = owner ? owner.rootPid : topmost(snapshot, listener.pids);
    const root = snapshot.processes.get(rootPid);
    if (!root) {
      continue;
    }
    const key = `${root.pid}:${root.startTime}`;
    add(
      key,
      () => ({
        key,
        root,
        terminal: owner?.terminal,
        rootIsTerminalProcess: owner?.rootIsTerminalProcess ?? false,
        ports: [],
        listenerPids: [],
        linked: owner !== undefined,
      }),
      listener.port,
      listener.pids,
    );
  }

  const result = [...apps.values()];
  for (const app of result) {
    app.ports.sort((a, b) => a - b);
    app.listenerPids.sort((a, b) => a - b);
  }
  return result.sort((a, b) => a.ports[0] - b.ports[0]);
}

/**
 * Finds the top of VS Code's own process tree.
 *
 * Climbs from the extension host while the parent belongs to the same user and is not process 1. In Codespaces this is the shell that started the VS Code server; terminals, the extension host and other extensions all live below it.
 *
 * @param snapshot The processes to walk.
 * @param selfPid The extension host's process ID.
 * @return The process ID of the top of the tree.
 */
export function vscodeRootPid(snapshot: Snapshot, selfPid: number): number {
  let cur = selfPid;
  const self = snapshot.processes.get(selfPid);
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const proc = snapshot.processes.get(cur);
    const parent = proc ? snapshot.processes.get(proc.ppid) : undefined;
    if (!proc || !parent || parent.pid <= 1 || parent.uid !== self?.uid) {
      return cur;
    }
    cur = parent.pid;
  }
  return cur;
}

export type UnlinkedKind = 'leftover' | 'vscode' | 'other';

/**
 * Says why an app is not linked to a terminal.
 *
 * `leftover` is yours but outside VS Code, such as an app whose terminal closed or one in tmux. `vscode` is part of VS Code or another extension. `other` is owned by root, another user or a container, so its process is not visible.
 *
 * @param app An app with `linked` set to false.
 * @param snapshot The processes to walk.
 * @param vscodeRoot The top of VS Code's process tree, from `vscodeRootPid`.
 * @param uid The current user's ID.
 * @return The kind of unlinked app.
 */
export function classifyUnlinked(app: App, snapshot: Snapshot, vscodeRoot: number, uid: number): UnlinkedKind {
  if (!app.root || app.root.uid !== uid) {
    return 'other';
  }
  return ancestorsOf(snapshot, app.root.pid).has(vscodeRoot) ? 'vscode' : 'leftover';
}
