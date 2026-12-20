import { readFileSync } from 'fs';
import { join } from 'path';
import type { ProcFs } from '../src/scanner';

export interface Fixture {
  files: Record<string, string>;
  links: Record<string, string>;
}

/** Fixtures live in the source tree; tests run from out/test, so resolve from the repo root. */
export function loadFixture(name: string): Fixture {
  const path = join(__dirname, '..', '..', 'test', 'fixtures', `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as Fixture;
}

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

/** An in-memory /proc built from a fixture. `hidden` pids behave as if they had exited. */
export function fakeProcFs(fixture: Fixture, hidden: ReadonlySet<number> = new Set()): ProcFs {
  const pidOf = (path: string) => Number(/^\/proc\/(\d+)\//.exec(path)?.[1] ?? NaN);
  const visible = (path: string) => !hidden.has(pidOf(path));
  return {
    async readFile(path) {
      const text = fixture.files[path];
      if (text === undefined || !visible(path)) {
        throw enoent(path);
      }
      return text;
    },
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
