import { readFileSync } from 'fs';
import { join } from 'path';
import type { ProcFs } from '../src/scanner';

export interface Fixture {
  files: Record<string, string>;
  links: Record<string, string>;
}

/**
 * Loads a saved /proc sample. Fixtures live in the source tree, and tests run from `out/test`, so the path is resolved from the repository root.
 *
 * @param name The file name without `.json`.
 * @return The saved files and links.
 */
export function loadFixture(name: string): Fixture {
  const path = join(__dirname, '..', '..', 'test', 'fixtures', `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as Fixture;
}

/**
 * Builds the error Node throws for a missing file.
 *
 * @param path The path that does not exist.
 * @return An error with code `ENOENT`.
 */
function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

/**
 * Builds an in-memory /proc from a fixture.
 *
 * @param fixture The saved files and links.
 * @param hidden Processes that behave as if they had exited.
 * @return A file system the scanner can read.
 */
export function fakeProcFs(fixture: Fixture, hidden: ReadonlySet<number> = new Set()): ProcFs {
  /**
   * Extracts the process ID from a /proc path.
   *
   * @param path A path under /proc.
   * @return The process ID, or NaN for paths such as /proc/net/tcp.
   */
  const pidOf = (path: string) => Number(/^\/proc\/(\d+)\//.exec(path)?.[1] ?? NaN);
  /**
   * Tells whether a path belongs to a process that has not been hidden.
   *
   * @param path A path under /proc.
   * @return False when the path belongs to a hidden process.
   */
  const visible = (path: string) => !hidden.has(pidOf(path));
  return {
    /**
     * Reads a file from the fixture.
     *
     * @param path The file to read.
     * @return The saved contents.
     */
    async readFile(path) {
      const text = fixture.files[path];
      if (text === undefined || !visible(path)) {
        throw enoent(path);
      }
      return text;
    },
    /**
     * Lists a directory from the fixture.
     *
     * @param path The directory to list.
     * @return The names found directly under the path.
     */
    async readdir(path) {
      const prefix = path.endsWith('/') ? path : `${path}/`;
      const names = new Set<string>();
      for (const key of [...Object.keys(fixture.files), ...Object.keys(fixture.links)]) {
        if (key.startsWith(prefix) && visible(key)) {
          names.add(key.slice(prefix.length).split('/')[0]);
        }
      }
      if (names.size === 0) {
        throw enoent(path);
      }
      return [...names];
    },
    /**
     * Reads a link from the fixture.
     *
     * @param path The link to read.
     * @return The saved target.
     */
    async readlink(path) {
      const target = fixture.links[path];
      if (target === undefined || !visible(path)) {
        throw enoent(path);
      }
      return target;
    },
  };
}

/** Terminals open in the fixture's VS Code window. */
export const fixtureTerminals = [
  { id: 1, name: 'bash', pid: 400 },
  { id: 2, name: 'bash', pid: 500 },
  { id: 3, name: 'zsh', pid: 700 },
  { id: 4, name: 'Task - serve', pid: 800 },
  { id: 5, name: 'bash', pid: 900 },
];

/** The extension host's PID in the fixture. */
export const fixtureSelfPid = 200;
export const fixtureUid = 1000;
