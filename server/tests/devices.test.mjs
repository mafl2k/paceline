// Device tokens (device sign-in spec): pure functions on the club object.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEVICE_MS, RENEW_MS, MAX_DEVICES, deviceLabel, addDevice, liveDevice, needsRenew, renewDevice,
    endDevice, endOtherDevices, endAllDevices, deviceOfHash, devicesOf, expiredDevices,
} from '../devices.mjs';
import {addLink, addConfirm, addEmailToken} from '../tokens.mjs';
import {newToken, tokenHash} from '../ids.mjs';
import {club} from './helpers.mjs';

const NOW = Date.parse('2026-11-28T10:00:00.000Z');
const iso = ms => new Date(ms).toISOString();
const HOUR = 3600 * 1000;

test('constants', () => {
    assert.equal(DEVICE_MS, 30 * 24 * HOUR);
    assert.equal(RENEW_MS, 24 * HOUR);
    assert.equal(MAX_DEVICES, 10);
});

test('deviceLabel maps the common browsers and never returns more than a short label', () => {
    const cases = [
        ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
        ['Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 'Safari on iPad'],
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15', 'Safari on Mac'],
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', 'Chrome on Mac'],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', 'Chrome on Windows'],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0', 'Edge on Windows'],
        ['Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0', 'Firefox on Linux'],
        ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
        ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1', 'Chrome on iPhone'],
        [undefined, 'Browser'],
        ['', 'Browser'],
        ['curl/8', 'Browser'],
    ];
    for (const [ua, label] of cases) {
        assert.equal(deviceLabel(ua), label, String(ua).slice(0, 60));
    }
    // a hostile or long header never comes back
    const long = 'Mozilla/5.0 (Windows NT 10.0) Chrome/1 ' + 'x'.repeat(5000) + '<script>';
    assert.equal(deviceLabel(long), 'Chrome on Windows');
    assert.equal(deviceLabel('<b>Chrome/1</b> ' + 'y'.repeat(300)), 'Chrome');
    assert.ok(deviceLabel('Firefox/1 ' + 'z'.repeat(1000)).length <= 40);
});

test('addDevice stores only the hash, 30 days, usedAt = createdAt', () => {
    const c = club();
    const t = newToken();
    const out = addDevice(c, {label: 'Safari on iPhone', via: 'mail'}, NOW, t);
    assert.equal(out.token, t.token);
    assert.equal(out.ended, null);
    assert.match(out.id, /^[0-9a-hjkmnp-tv-z]{8}$/);
    assert.equal(c.tokens.length, 1);
    const d = c.tokens[0];
    assert.deepEqual(d, {
        hash: tokenHash(t.token), kind: 'device', id: out.id, label: 'Safari on iPhone', via: 'mail',
        createdAt: iso(NOW), usedAt: iso(NOW), expiresAt: iso(NOW + DEVICE_MS),
    });
    assert.ok(!JSON.stringify(c.tokens).includes(t.token), 'the plain token is in no field');
    // without a pre-drawn token one is made
    const o2 = addDevice(c, {label: 'x', via: 'discord'}, NOW);
    assert.equal(c.tokens.at(-1).hash, tokenHash(o2.token));
    assert.equal(c.tokens.at(-1).via, 'discord');
});

test('the 11th device ends the one used longest ago', () => {
    const c = club();
    const outs = [];
    for (let i = 0; i < MAX_DEVICES; i++) {
        outs.push(addDevice(c, {label: `Device ${i}`, via: 'mail'}, NOW + i * HOUR));
    }
    assert.equal(devicesOf(c, NOW + 20 * HOUR).length, 10);
    // Device 0 is the oldest; use it, so Device 1 is the oldest now
    renewDevice(c, tokenHash(outs[0].token), NOW + 15 * HOUR);
    const o = addDevice(c, {label: 'Eleventh', via: 'mail'}, NOW + 16 * HOUR);
    assert.equal(o.ended, 'Device 1');
    assert.equal(devicesOf(c, NOW + 20 * HOUR).length, 10);
    assert.equal(deviceOfHash(c, tokenHash(outs[1].token)), null);
    assert.ok(deviceOfHash(c, tokenHash(outs[0].token)));
    assert.ok(deviceOfHash(c, tokenHash(o.token)));
});

test('liveDevice: not for an expired device, a link token with the same hash, or an unknown hash', () => {
    const c = club();
    const t = newToken();
    addDevice(c, {label: 'A', via: 'mail'}, NOW, t);
    assert.ok(liveDevice(c, t.hash, NOW + DEVICE_MS - 1));
    assert.equal(liveDevice(c, t.hash, NOW + DEVICE_MS + 1), null);
    assert.equal(liveDevice(c, newToken().hash, NOW), null);
    const c2 = club();
    const l = newToken();
    addLink(c2, NOW, l);
    assert.equal(liveDevice(c2, l.hash, NOW), null);
    // a device record with an unreadable expiry is not live
    const c3 = club();
    addDevice(c3, {label: 'A', via: 'mail'}, NOW, t);
    c3.tokens[0].expiresAt = 'nonsense';
    assert.equal(liveDevice(c3, t.hash, NOW), null);
});

test('needsRenew: false at 23 h 59 min, true at 24 h; renewDevice moves usedAt and expiresAt', () => {
    const c = club();
    const t = newToken();
    addDevice(c, {label: 'A', via: 'mail'}, NOW, t);
    const d = c.tokens[0];
    assert.equal(needsRenew(d, NOW + 24 * HOUR - 60000), false);
    assert.equal(needsRenew(d, NOW + 24 * HOUR), true);
    const later = NOW + 25 * HOUR;
    assert.equal(renewDevice(c, t.hash, later), true);
    assert.equal(d.usedAt, iso(later));
    assert.equal(d.expiresAt, iso(later + DEVICE_MS));
    assert.equal(d.createdAt, iso(NOW));
    assert.equal(needsRenew(d, later), false);
    assert.equal(renewDevice(c, newToken().hash, later), false);
    // an expired device is not renewed
    assert.equal(renewDevice(c, t.hash, later + DEVICE_MS + 1), false);
});

test('endDevice, endOtherDevices, endAllDevices', () => {
    const c = club();
    const a = addDevice(c, {label: 'A', via: 'mail'}, NOW);
    const b = addDevice(c, {label: 'B', via: 'mail'}, NOW + 1);
    const d = addDevice(c, {label: 'C', via: 'discord'}, NOW + 2);
    addLink(c, NOW);
    addConfirm(c, {action: 'delete'}, NOW);
    addEmailToken(c, 'new@example.org', NOW);
    const others = c.tokens.length - 3;
    assert.equal(endDevice(c, 'nope'), null);
    assert.equal(endDevice(c, b.id).label, 'B');
    assert.equal(devicesOf(c, NOW + 5).length, 2);
    assert.equal(endOtherDevices(c, tokenHash(d.token)), 1);
    assert.deepEqual(devicesOf(c, NOW + 5).map(x => x.id), [d.id]);
    assert.equal(deviceOfHash(c, tokenHash(a.token)), null);
    assert.equal(endOtherDevices(c, tokenHash(d.token)), 0);
    addDevice(c, {label: 'E', via: 'mail'}, NOW);
    assert.equal(endAllDevices(c), 2);
    assert.equal(devicesOf(c, NOW + 5).length, 0);
    assert.equal(c.tokens.length, others, 'link, confirm and email tokens stay');
    assert.deepEqual(c.tokens.map(x => x.kind).sort(), ['confirm', 'email', 'link']);
});

test('devicesOf: live devices, newest usedAt first; expiredDevices: the others', () => {
    const c = club();
    const a = addDevice(c, {label: 'A', via: 'mail'}, NOW);
    const b = addDevice(c, {label: 'B', via: 'mail'}, NOW + 2 * HOUR);
    const d = addDevice(c, {label: 'C', via: 'mail'}, NOW + HOUR);
    addLink(c, NOW);
    assert.deepEqual(devicesOf(c, NOW + 3 * HOUR).map(x => x.id), [b.id, d.id, a.id]);
    assert.deepEqual(expiredDevices(c, NOW + 3 * HOUR), []);
    const t = NOW + DEVICE_MS + HOUR / 2;       // A (created NOW) is over, B and C are not
    assert.deepEqual(expiredDevices(c, t).map(x => x.id), [a.id]);
    assert.deepEqual(devicesOf(c, t).map(x => x.id), [b.id, d.id]);
});
