import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { describe, Positions } from '../../web/phone/links';

mock.timers.enable({ apis: ['setTimeout'] });

test('positions add up, and the last is repeated in case it was lost', () => {
    const sent: { n: number; x: number; y: number }[] = [];
    const positions = new Positions((data) => sent.push(JSON.parse(data)));
    positions.move(3, 1);
    positions.move(-1, 4);
    assert.deepEqual(sent.map(({ x, y }) => [x, y]), [[3, 1], [2, 5]]);
    mock.timers.tick(1000);
    assert.deepEqual(sent.slice(2).map(({ x, y }) => [x, y]), [[2, 5], [2, 5], [2, 5]]);
    assert.deepEqual(sent.map(({ n }) => n), [1, 2, 3, 4, 5]);
});

test('a click takes the position along, once', () => {
    const positions = new Positions(() => {});
    assert.equal(positions.settle(), null);
    positions.move(3, 1);
    assert.deepEqual(JSON.parse(positions.settle()!), { t: 'at', n: 2, x: 3, y: 1 });
    assert.equal(positions.settle(), null);
});

test('describes the computer to the browser', () => {
    const info = { page: '', ip: '192.168.1.5', port: 3005, fingerprint: 'ab01', password: 'pw' };
    const sdp = describe(info, 'v=0\r\nm=application\r\na=mid:data\r\n');
    assert.match(sdp, /a=mid:data\r\n/);
    assert.match(sdp, /a=fingerprint:sha-256 AB:01\r\n/);
    assert.match(sdp, /udp \d+ 192\.168\.1\.5 3005 typ host\r\n/);
});
