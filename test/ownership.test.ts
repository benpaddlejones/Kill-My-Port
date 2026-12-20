import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { ancestorsOf, classifyUnlinked, commandLabel, descendantsOf, findAppRoot, findApps, vscodeRootPid } from '../src/ownership';
import { scan } from '../src/scanner';
import type { Snapshot } from '../src/types';
import { fakeProcFs, fixtureTerminals, loadFixture } from './fakeProc';

let snapshot: Snapshot;
before(async () => {
  snapshot = await scan(fakeProcFs(loadFixture('codespace')));
});

/**
 * Indexes the fixture's terminals by process ID.
 *
 * @return The terminals, keyed by process ID.
 */
const terminalsByPid = () => new Map(fixtureTerminals.map((t) => [t.pid, t]));

describe('findAppRoot', () => {
  it('finds the process directly below the shell', () => {
    const root = findAppRoot(snapshot, 430, terminalsByPid());
    assert.equal(root?.rootPid, 410, 'vite (430) belongs to npm run dev (410)');
    assert.equal(root?.terminal.pid, 400);
    assert.equal(root?.rootIsTerminalProcess, false);
  });

  it('treats a non-shell terminal process as the app (tasks)', () => {
    const root = findAppRoot(snapshot, 800, terminalsByPid());
    assert.equal(root?.rootPid, 800);
    assert.equal(root?.rootIsTerminalProcess, true);
  });

  it('never returns the shell itself', () => {
    assert.equal(findAppRoot(snapshot, 400, terminalsByPid()), undefined);
  });

  it('returns undefined for processes outside any terminal', () => {
    assert.equal(findAppRoot(snapshot, 100, terminalsByPid()), undefined);
    assert.equal(findAppRoot(snapshot, 600, terminalsByPid()), undefined);
  });
});

describe('findApps', () => {
  it('groups listeners into apps', () => {
    const apps = findApps(snapshot, fixtureTerminals);
    const linked = apps.filter((a) => a.linked).map((a) => [a.root?.pid, a.ports]);
    assert.deepEqual(linked, [
      [910, [3000, 8080]],
      [800, [4000]],
      [410, [5173]],
      [510, [8000]],
    ]);
  });

  it('labels a row with the command that was typed', () => {
    const npm = findApps(snapshot, fixtureTerminals).find((a) => a.root?.pid === 410)!;
    assert.equal(commandLabel(npm.root!), 'npm run dev');
    assert.equal(npm.terminal?.name, 'bash');
  });

  it('lists everything else as not linked', () => {
    const unlinked = findApps(snapshot, fixtureTerminals).filter((a) => !a.linked);
    assert.deepEqual(unlinked.map((a) => a.ports[0]).sort((a, b) => a - b), [22, 80, 3001, 34567]);
    assert.equal(unlinked.find((a) => a.ports[0] === 22)?.root, undefined);
  });

  it('links nothing when there are no terminals', () => {
    assert.ok(findApps(snapshot, []).every((a) => !a.linked));
  });
});

describe('tree helpers', () => {
  it('lists descendants', () => {
    assert.deepEqual(descendantsOf(snapshot, 410).sort(), [420, 430]);
    assert.deepEqual(descendantsOf(snapshot, 430), []);
  });
  it('lists ancestors including process 1', () => {
    assert.deepEqual([...ancestorsOf(snapshot, 200)], [200, 100, 1]);
  });
});

describe('classifyUnlinked', () => {
  it('finds the top of VS Code\'s process tree', () => {
    assert.equal(vscodeRootPid(snapshot, 200), 100);
  });

  it('keeps only leftover apps of your own', () => {
    const kinds = Object.fromEntries(
      findApps(snapshot, fixtureTerminals)
        .filter((a) => !a.linked)
        .map((a) => [a.ports[0], classifyUnlinked(a, snapshot, 100, 1000)]),
    );
    assert.deepEqual(kinds, { 22: 'other', 80: 'other', 3001: 'leftover', 34567: 'vscode' });
  });
});
