import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readProcess, scan } from '../src/scanner';
import { stopApp, type StopDeps } from '../src/stopper';
import { fakeProcFs, fixtureSelfPid, fixtureTerminals, fixtureUid, loadFixture } from './fakeProc';

/**
 * Builds a fake system where signals remove processes from the fixture.
 *
 * @param options Settings for the fake system.
 * @param options.ignoresTerm Processes that ignore SIGTERM and only die from SIGKILL.
 * @param options.protectedPorts Ports that must never be stopped.
 * @return The dependencies for `stopApp`, the signals sent, the processes that have died and a lookup for start times.
 */
function system(options: { ignoresTerm?: number[]; protectedPorts?: number[] } = {}) {
  const fixture = loadFixture('codespace');
  const dead = new Set<number>();
  const signals: [number, string][] = [];
  /**
   * Builds the fixture's /proc without the processes that have died.
   *
   * @return A file system the scanner can read.
   */
  const fs = () => fakeProcFs(fixture, dead);
  const deps: StopDeps = {
    /**
     * Scans the fake /proc. A socket closes when every process that held it has exited.
     *
     * @return The processes and listeners that remain.
     */
    scan: async () => {
      // A socket closes when every process that held it has exited.
      /**
       * Finds the processes that hold a socket open.
       *
       * @param inode The socket to look for.
       * @return The process IDs, including ones that have died.
       */
      const holders = (inode: string) =>
        Object.entries(fixture.links)
          .filter(([, target]) => target === `socket:[${inode}]`)
          .map(([path]) => Number(path.split('/')[2]));
      const snap = await scan(fs());
      return {
        ...snap,
        listeners: snap.listeners.filter((l) => {
          const pids = holders(l.inode);
          return pids.length === 0 || pids.some((p) => !dead.has(p));
        }),
      };
    },
    /**
     * Reads one process from the fake /proc.
     *
     * @param pid The process to read.
     * @return The process, or undefined when it has died.
     */
    readProcess: (pid) => readProcess(pid, fs()),
    /**
     * Builds the safety context for the fixture's codespace.
     *
     * @param snapshot The snapshot to check against.
     * @return The safety context.
     */
    context: (snapshot) => ({
      snapshot,
      terminals: fixtureTerminals,
      selfPid: fixtureSelfPid,
      uid: fixtureUid,
      protectedPorts: options.protectedPorts ?? [],
    }),
    /**
     * Records the signal and kills the process unless it ignores that signal.
     *
     * @param pid The process to signal.
     * @param signal The signal to send.
     */
    kill: (pid, signal) => {
      signals.push([pid, signal]);
      if (dead.has(pid)) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      if (signal === 'SIGKILL' || !options.ignoresTerm?.includes(pid)) {
        dead.add(pid);
      }
    },
    /**
     * Returns at once, so tests do not wait.
     *
     * @return A promise that has already resolved.
     */
    sleep: async () => undefined,
    gracePeriodMs: 3000,
  };

  /**
   * Reads a process's start time from its saved stat file.
   *
   * @param pid The process to look up.
   * @return The start time in clock ticks.
   */
  const startOf = (pid: number) => /\s(\d+) \d+ \d+\n$/.exec(fixture.files[`/proc/${pid}/stat`])![1];
  return { deps, signals, dead, startOf };
}

describe('stopApp', () => {
  it('stops the app root and everything below it, leaving the shell', async () => {
    const sys = system();
    const result = await stopApp({ pid: 410, startTime: sys.startOf(410) }, [5173], sys.deps);
    assert.equal(result.ok, true);
    assert.deepEqual(result.terminated.sort(), [410, 420, 430]);
    assert.deepEqual(result.forced, []);
    assert.deepEqual(result.portsStillInUse, []);
    assert.ok(!sys.dead.has(400), 'the terminal shell survives');
    assert.ok(!sys.dead.has(510), 'other apps keep running');
    assert.ok(sys.signals.every(([, s]) => s === 'SIGTERM'));
  });

  it('forces an app that ignores SIGTERM after the grace period', async () => {
    const sys = system({ ignoresTerm: [430] });
    const result = await stopApp({ pid: 410, startTime: sys.startOf(410) }, [5173], sys.deps);
    assert.equal(result.ok, true);
    assert.deepEqual(result.forced, [430]);
    assert.ok(sys.dead.has(430));
  });

  it('stops every port of a multi-port app', async () => {
    const sys = system();
    const result = await stopApp({ pid: 910, startTime: sys.startOf(910) }, [3000, 8080], sys.deps);
    assert.equal(result.ok, true);
    assert.deepEqual(result.terminated.sort(), [910, 920, 930]);
  });

  it('stops a task whose terminal process is the app', async () => {
    const sys = system();
    const result = await stopApp({ pid: 800, startTime: sys.startOf(800) }, [4000], sys.deps);
    assert.equal(result.ok, true);
    assert.deepEqual(result.terminated, [800]);
  });

  for (const pid of [1, 100, 200, 300, 400, 600]) {
    it(`sends no signal at all when asked to stop process ${pid}`, async () => {
      const sys = system();
      const result = await stopApp({ pid, startTime: sys.startOf(pid) }, [], sys.deps);
      assert.equal(result.ok, false);
      assert.ok(result.refusedReason);
      assert.deepEqual(sys.signals, []);
    });
  }

  it('sends no signal when the PID was reused', async () => {
    const sys = system();
    const result = await stopApp({ pid: 410, startTime: '1' }, [5173], sys.deps);
    assert.match(result.refusedReason ?? '', /replaced/);
    assert.deepEqual(sys.signals, []);
  });

  it('respects protected ports', async () => {
    const sys = system({ protectedPorts: [8000] });
    const result = await stopApp({ pid: 510, startTime: sys.startOf(510) }, [8000], sys.deps);
    assert.match(result.refusedReason ?? '', /protectedPorts/);
    assert.deepEqual(sys.signals, []);
  });
});
