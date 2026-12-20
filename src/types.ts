/** One process, as read from /proc/<pid>. */
export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** Short name from /proc/<pid>/stat, without parentheses. */
  comm: string;
  /** Single-letter state from /proc/<pid>/stat, such as R, S or Z. */
  state: string;
  /** Start time in clock ticks since boot. Together with pid it identifies a process uniquely. */
  startTime: string;
  /** Real user ID, or -1 when it could not be read. */
  uid: number;
  /** Command-line arguments; empty for kernel threads and zombies. */
  cmdline: string[];
}

/** A TCP socket in the LISTEN state. */
export interface Listener {
  port: number;
  inode: string;
  family: 4 | 6;
  address: string;
  /** Processes holding this socket open. Empty when the owner is not visible (another user, a container). */
  pids: number[];
}

/** A point-in-time view of processes and listening sockets. */
export interface Snapshot {
  processes: Map<number, ProcessInfo>;
  listeners: Listener[];
}

/** A terminal open in this VS Code window, identified by its process ID. */
export interface TerminalRef {
  /** Stable key used to look the terminal up again in the UI layer. */
  id: number;
  name: string;
  pid: number;
}

/** A process identity that survives PID reuse. */
export interface ProcessIdentity {
  pid: number;
  startTime: string;
}

/** One row in the Running Apps panel. */
export interface App {
  /** Unique key: `<pid>:<startTime>` for known roots, `port:<n>` for listeners with an unknown owner. */
  key: string;
  /** The process directly below the terminal's shell, or the terminal process itself for tasks. */
  root?: ProcessInfo;
  terminal?: TerminalRef;
  /** True when the terminal's own process is the app (no shell in between), such as some tasks. */
  rootIsTerminalProcess: boolean;
  ports: number[];
  listenerPids: number[];
  /** True when the app traces back to a terminal in this window. */
  linked: boolean;
}

export type Verdict = { allowed: true } | { allowed: false; reason: string };
