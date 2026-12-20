import { promises as fsp } from 'fs';
import type { Listener, ProcessInfo, Snapshot } from './types';

/** The few file operations the scanner needs, so tests can supply saved /proc samples. */
export interface ProcFs {
  /**
   * Reads a text file.
   *
   * @param path The file to read.
   * @return The contents of the file.
   */
  readFile(path: string): Promise<string>;
  /**
   * Lists the names in a directory.
   *
   * @param path The directory to list.
   * @return The names of its entries.
   */
  readdir(path: string): Promise<string[]>;
  /**
   * Reads the target of a symbolic link.
   *
   * @param path The link to read.
   * @return The target of the link.
   */
  readlink(path: string): Promise<string>;
}

export const nodeProcFs: ProcFs = {
  /**
   * Reads a file from disk as UTF-8.
   *
   * @param path The file to read.
   * @return The contents of the file.
   */
  readFile: (path) => fsp.readFile(path, 'utf8'),
  /**
   * Lists a directory on disk.
   *
   * @param path The directory to list.
   * @return The names of its entries.
   */
  readdir: (path) => fsp.readdir(path),
  /**
   * Reads a symbolic link on disk.
   *
   * @param path The link to read.
   * @return The target of the link.
   */
  readlink: (path) => fsp.readlink(path),
};

const TCP_LISTEN = '0A';

/**
 * Parses /proc/net/tcp or /proc/net/tcp6 and keeps only sockets in the LISTEN state.
 *
 * @param text The contents of the file.
 * @param family The IP version of the file: 4 for tcp, 6 for tcp6.
 * @return The listening sockets, without their owners.
 */
export function parseProcNetTcp(text: string, family: 4 | 6): Omit<Listener, 'pids'>[] {
  const result: Omit<Listener, 'pids'>[] = [];
  const lines = text.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const fields = lines[i].trim().split(/\s+/);
    if (fields.length < 10 || fields[3] !== TCP_LISTEN) {
      continue;
    }
    const [addrHex, portHex] = fields[1].split(':');
    const port = parseInt(portHex, 16);
    const inode = fields[9];
    if (!Number.isFinite(port) || port <= 0 || inode === '0') {
      continue;
    }
    result.push({ port, inode, family, address: decodeAddress(addrHex, family) });
  }
  return result;
}

/**
 * Decodes the kernel's hex address: 32-bit words in host byte order, little-endian on x86 and arm.
 *
 * @param hex The address as written in /proc/net/tcp.
 * @param family The IP version of the address.
 * @return The address in dotted or colon form.
 */
export function decodeAddress(hex: string, family: 4 | 6): string {
  const bytes: number[] = [];
  for (let w = 0; w < hex.length; w += 8) {
    const word = hex.slice(w, w + 8);
    for (let b = 6; b >= 0; b -= 2) {
      bytes.push(parseInt(word.slice(b, b + 2), 16));
    }
  }
  if (family === 4) {
    return bytes.join('.');
  }
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  }
  const full = groups.join(':');
  if (full === '0:0:0:0:0:0:0:0') {
    return '::';
  }
  if (full === '0:0:0:0:0:0:0:1') {
    return '::1';
  }
  return full;
}

/**
 * Parses /proc/<pid>/stat. The command name may itself contain spaces and parentheses.
 *
 * @param text The contents of the file.
 * @return The ID, name, state, parent and start time, or undefined when the text is malformed.
 */
export function parseStat(text: string): Pick<ProcessInfo, 'pid' | 'comm' | 'state' | 'ppid' | 'startTime'> | undefined {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) {
    return undefined;
  }
  const pid = parseInt(text.slice(0, open), 10);
  const comm = text.slice(open + 1, close);
  // Fields after the name start at field 3 (state); starttime is field 22.
  const rest = text.slice(close + 2).trim().split(/\s+/);
  const state = rest[0];
  const ppid = parseInt(rest[1], 10);
  const startTime = rest[19];
  if (!Number.isFinite(pid) || !Number.isFinite(ppid) || startTime === undefined) {
    return undefined;
  }
  return { pid, comm, state, ppid, startTime };
}

/**
 * Reads the real user ID from /proc/<pid>/status.
 *
 * @param text The contents of the file.
 * @return The user ID, or -1 when it is missing.
 */
export function parseStatusUid(text: string): number {
  const match = /^Uid:\s+(\d+)/m.exec(text);
  return match ? parseInt(match[1], 10) : -1;
}

/**
 * Splits /proc/<pid>/cmdline into its arguments.
 *
 * @param text The contents of the file, separated by NUL characters.
 * @return The arguments, without the empty one after the final NUL.
 */
export function parseCmdline(text: string): string[] {
  const args = text.split('\0');
  while (args.length > 0 && args[args.length - 1] === '') {
    args.pop();
  }
  return args;
}

/**
 * Reads one process.
 *
 * @param pid The process to read.
 * @param fs Where to read /proc from; the real one by default.
 * @return The process, or undefined when it no longer exists.
 */
export async function readProcess(pid: number, fs: ProcFs = nodeProcFs): Promise<ProcessInfo | undefined> {
  let stat;
  try {
    stat = parseStat(await fs.readFile(`/proc/${pid}/stat`));
  } catch {
    return undefined;
  }
  if (!stat) {
    return undefined;
  }
  const [status, cmdline] = await Promise.all([
    fs.readFile(`/proc/${pid}/status`).catch(() => ''),
    fs.readFile(`/proc/${pid}/cmdline`).catch(() => ''),
  ]);
  return { ...stat, uid: parseStatusUid(status), cmdline: parseCmdline(cmdline) };
}

const SOCKET_LINK = /^socket:\[(\d+)\]$/;

/**
 * Reads every process and every listening TCP socket from /proc.
 *
 * Sockets whose owner cannot be seen, such as another user's, are returned with no owners.
 *
 * @param fs Where to read /proc from; the real one by default.
 * @return The processes and listeners at this moment.
 */
export async function scan(fs: ProcFs = nodeProcFs): Promise<Snapshot> {
  const [tcp4, tcp6, entries] = await Promise.all([
    fs.readFile('/proc/net/tcp').catch(() => ''),
    fs.readFile('/proc/net/tcp6').catch(() => ''),
    fs.readdir('/proc'),
  ]);
  const sockets = [...parseProcNetTcp(tcp4, 4), ...parseProcNetTcp(tcp6, 6)];
  const wanted = new Set(sockets.map((s) => s.inode));
  const owners = new Map<string, number[]>();
  const processes = new Map<number, ProcessInfo>();

  const pids = entries.filter((e) => /^\d+$/.test(e)).map(Number);
  await Promise.all(
    pids.map(async (pid) => {
      const info = await readProcess(pid, fs);
      if (!info) {
        return;
      }
      processes.set(pid, info);
      if (wanted.size === 0) {
        return;
      }
      // Fails with EACCES for other users' processes; those owners stay unknown.
      const fds = await fs.readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
      await Promise.all(
        fds.map(async (fd) => {
          const target = await fs.readlink(`/proc/${pid}/fd/${fd}`).catch(() => '');
          const match = SOCKET_LINK.exec(target);
          if (match && wanted.has(match[1])) {
            const list = owners.get(match[1]) ?? [];
            if (!list.includes(pid)) {
              list.push(pid);
            }
            owners.set(match[1], list);
          }
        }),
      );
    }),
  );

  const listeners: Listener[] = sockets.map((s) => ({ ...s, pids: (owners.get(s.inode) ?? []).sort((a, b) => a - b) }));
  return { processes, listeners };
}
