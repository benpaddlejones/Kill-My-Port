import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { checkApp, checkProcess, type SafetyContext } from '../src/safety';
import { scan } from '../src/scanner';
import type { Snapshot } from '../src/types';
import { fakeProcFs, fixtureSelfPid, fixtureTerminals, fixtureUid, loadFixture } from './fakeProc';

let snapshot: Snapshot;
before(async () => {
  snapshot = await scan(fakeProcFs(loadFixture('codespace')));
});

/**
 * Builds a safety context for the fixture's codespace.
 *
 * @param overrides Fields to change from the defaults.
 * @return The safety context.
 */
function ctx(overrides: Partial<SafetyContext> = {}): SafetyContext {
  return { snapshot, terminals: fixtureTerminals, selfPid: fixtureSelfPid, uid: fixtureUid, protectedPorts: [], ...overrides };
}

/**
 * Reads a process's identity from the fixture.
 *
 * @param pid The process to look up.
 * @return The process ID and its start time.
 */
const identity = (pid: number) => ({ pid, startTime: snapshot.processes.get(pid)?.startTime ?? '0' });

/**
 * Asserts that an app is refused for a reason that matches a pattern.
 *
 * @param pid The app root to check.
 * @param pattern What the reason must match.
 * @param c The safety context to check with.
 */
function refusedWith(pid: number, pattern: RegExp, c = ctx()) {
  const verdict = checkApp(identity(pid), c);
  assert.equal(verdict.allowed, false, `process ${pid} should be refused`);
  if (!verdict.allowed) {
    assert.match(verdict.reason, pattern);
  }
}

describe('checkApp', () => {
  it('allows apps started from a terminal', () => {
    for (const pid of [410, 510, 800, 910]) {
      assert.deepEqual(checkApp(identity(pid), ctx()), { allowed: true }, `process ${pid}`);
    }
  });

  it('refuses every process except the four app roots', () => {
    const allowed = new Set([410, 510, 800, 910]);
    for (const pid of snapshot.processes.keys()) {
      if (!allowed.has(pid)) {
        assert.equal(checkApp(identity(pid), ctx()).allowed, false, `process ${pid} must be refused`);
      }
    }
  });

  it('rule 1: refuses processes not started from a terminal', () => {
    refusedWith(600, /not started from a terminal/);
    refusedWith(300, /not started from a terminal/); // the pty host
    refusedWith(410, /not started from a terminal/, ctx({ terminals: [] }));
  });

  it('rule 1: refuses a listener that is not the app root', () => {
    refusedWith(430, /not started from a terminal/);
  });

  it('rule 2: refuses the shell', () => {
    refusedWith(400, /shell of terminal/);
    refusedWith(700, /shell of terminal/);
  });

  it('rule 3: refuses the extension host, its parents and process 1', () => {
    refusedWith(200, /VS Code or the system/);
    refusedWith(100, /VS Code or the system/);
    refusedWith(1, /never stopped/);
  });

  it('rule 3: refuses an app whose tree contains one of our ancestors', () => {
    // Pretend the extension host runs inside the npm tree.
    refusedWith(410, /VS Code or system process|VS Code or the system/, ctx({ selfPid: 430 }));
  });

  it('rule 4: refuses an app that is not listening', () => {
    const quiet = { ...snapshot, listeners: snapshot.listeners.filter((l) => l.port !== 8000) };
    refusedWith(510, /not listening/, ctx({ snapshot: quiet }));
  });

  it('rule 5: refuses a reused PID', () => {
    const verdict = checkApp({ pid: 410, startTime: '999999' }, ctx());
    assert.deepEqual(verdict, { allowed: false, reason: 'process 410 was replaced by a different process' });
  });

  it('rule 6: refuses processes owned by another user', () => {
    refusedWith(710, /another user/);
    refusedWith(410, /another user/, ctx({ uid: 1001 }));
  });

  it('refuses protected ports', () => {
    refusedWith(510, /protectedPorts/, ctx({ protectedPorts: [8000] }));
  });

  it('refuses a process that has exited', () => {
    refusedWith(4242, /no longer running/);
  });
});

describe('checkProcess', () => {
  it('allows a child process of an app', () => {
    assert.deepEqual(checkProcess(identity(430), ctx()), { allowed: true });
  });
  it('refuses invalid PIDs', () => {
    assert.equal(checkProcess({ pid: 0, startTime: '0' }, ctx()).allowed, false);
    assert.equal(checkProcess({ pid: -1, startTime: '0' }, ctx()).allowed, false);
  });
});
