import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeAddress, parseCmdline, parseProcNetTcp, parseStat, parseStatusUid, scan } from '../src/scanner';
import { fakeProcFs, loadFixture } from './fakeProc';

describe('parseProcNetTcp', () => {
  const sample = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:4752 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 51845 1 0000000000000000 100 0 0 10 0',
    '   1: 0100007F:C350 0100007F:0BB8 01 00000000:00000000 00:00000000 00000000  1000        0 51846 1 0000000000000000 100 0 0 10 0',
    '   2: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 0 1 0000000000000000 100 0 0 10 0',
    '',
  ].join('\n');

  it('keeps only LISTEN rows with a real inode', () => {
    assert.deepEqual(parseProcNetTcp(sample, 4), [{ port: 0x4752, inode: '51845', family: 4, address: '127.0.0.1' }]);
  });

  it('ignores the header and blank lines', () => {
    assert.deepEqual(parseProcNetTcp('  sl  local_address\n\n', 4), []);
  });
});

describe('decodeAddress', () => {
  it('decodes IPv4', () => {
    assert.equal(decodeAddress('0100007F', 4), '127.0.0.1');
    assert.equal(decodeAddress('00000000', 4), '0.0.0.0');
  });
  it('decodes IPv6', () => {
    assert.equal(decodeAddress('00000000000000000000000000000000', 6), '::');
    assert.equal(decodeAddress('00000000000000000000000001000000', 6), '::1');
  });
});

describe('parseStat', () => {
  it('reads ppid and start time', () => {
    const stat = '7046 (cat) R 7042 7046 7042 0 -1 4194304 106 0 0 0 0 0 0 0 20 0 1 0 226156 6414336 448 18446744073709551615';
    assert.deepEqual(parseStat(stat), { pid: 7046, comm: 'cat', state: 'R', ppid: 7042, startTime: '226156' });
  });
  it('handles names with spaces and parentheses', () => {
    const stat = '12 (my (weird) app) S 1 12 12 0 -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 999 0 0';
    assert.deepEqual(parseStat(stat), { pid: 12, comm: 'my (weird) app', state: 'S', ppid: 1, startTime: '999' });
  });
  it('rejects malformed input', () => {
    assert.equal(parseStat('garbage'), undefined);
  });
});

describe('parseStatusUid and parseCmdline', () => {
  it('reads the real uid', () => {
    assert.equal(parseStatusUid('Name:\tx\nUid:\t1000\t0\t0\t0\n'), 1000);
    assert.equal(parseStatusUid('Name:\tx\n'), -1);
  });
  it('splits on NUL and drops the trailing empty argument', () => {
    assert.deepEqual(parseCmdline('npm\0run\0dev\0'), ['npm', 'run', 'dev']);
    assert.deepEqual(parseCmdline(''), []);
  });
});

describe('scan', () => {
  it('reads processes and links listeners to their owners', async () => {
    const snapshot = await scan(fakeProcFs(loadFixture('codespace')));
    assert.equal(snapshot.processes.size, 20);
    const byPort = new Map(snapshot.listeners.map((l) => [l.port, l]));
    assert.deepEqual(byPort.get(5173)?.pids, [430]);
    assert.equal(byPort.get(5173)?.family, 6);
    assert.deepEqual(byPort.get(8000)?.pids, [510]);
    assert.deepEqual(byPort.get(22)?.pids, [], 'root-owned sockets have no visible owner');
  });

  it('never counts connected sockets as listeners (rule 4)', async () => {
    const snapshot = await scan(fakeProcFs(loadFixture('codespace')));
    // The VS Code server (100) is connected to :5173 for port forwarding; it must not own :5173.
    const owners5173 = snapshot.listeners.filter((l) => l.port === 5173).flatMap((l) => l.pids);
    assert.ok(!owners5173.includes(100));
    assert.ok(!snapshot.listeners.some((l) => l.port === 0xc350));
  });

  it('works when /proc/net/tcp6 is missing', async () => {
    const fixture = loadFixture('codespace');
    delete fixture.files['/proc/net/tcp6'];
    const snapshot = await scan(fakeProcFs(fixture));
    assert.ok(!snapshot.listeners.some((l) => l.port === 5173));
    assert.ok(snapshot.listeners.some((l) => l.port === 8000));
  });
});
