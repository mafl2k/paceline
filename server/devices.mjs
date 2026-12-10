// A person's device sign-ins (device sign-in spec, captain accounts): one token per signed-in
// browser, stored as a `kind: 'device'` record in person.tokens next to its confirm and email tokens
// (tokens.mjs). Only the sha256 of the token is stored. Pure: the functions change the object they
// get (the person's clone inside a store change; the parameter is still called `club`, the shape is
// the same) and take the time as `now` (ms). Times are stored as ISO strings.
//   30 days, renewed on use (at most once a day, see needsRenew), at most 10 per person
import {newToken, randomId} from './ids.mjs';

export const DEVICE_MS = 30 * 24 * 3600 * 1000;
export const RENEW_MS = 24 * 3600 * 1000;
export const MAX_DEVICES = 10;

const iso = ms => new Date(ms).toISOString();

// An unreadable expiresAt counts as expired (as in tokens.mjs).
const expired = (d, now) => !(Date.parse(d.expiresAt) >= now);

const isDevice = tk => tk !== null && typeof tk === 'object' && tk.kind === 'device';

// A missing or unreadable usedAt counts as long ago.
const usedMs = d => Date.parse(d.usedAt) || 0;


// "Chrome on Mac" from a User-Agent: a short fixed label, never any of the header's own text.
export function deviceLabel(userAgent) {
    const ua = typeof userAgent === 'string' ? userAgent.slice(0, 600) : '';
    let browser = null;
    if (/\bEdg(e|A|iOS)?\//.test(ua)) {
        browser = 'Edge';
    } else if (/\b(OPR|Opera)\//.test(ua)) {
        browser = 'Opera';
    } else if (/\bFxiOS\/|\bFirefox\//.test(ua)) {
        browser = 'Firefox';
    } else if (/\b(CriOS|Chrome|Chromium)\//.test(ua)) {
        browser = 'Chrome';
    } else if (/\bSafari\//.test(ua)) {
        browser = 'Safari';
    }
    if (!browser) {
        return 'Browser';
    }
    let os = null;
    if (/\biPhone\b/.test(ua)) {
        os = 'iPhone';
    } else if (/\biPad\b/.test(ua)) {
        os = 'iPad';
    } else if (/\bAndroid\b/.test(ua)) {
        os = 'Android';
    } else if (/\bWindows\b/.test(ua)) {
        os = 'Windows';
    } else if (/\bMacintosh\b|\bMac OS X\b/.test(ua)) {
        os = 'Mac';
    } else if (/\bLinux\b|\bX11\b/.test(ua)) {
        os = 'Linux';
    }
    return os ? `${browser} on ${os}` : browser;
}


// A new device token for the person. The oldest-used device goes when there would be more than 10;
// `ended` is its label (else null). `t` is an optional pre-drawn newToken(), so a route can store the
// token only after it was set. The plain token is only returned.
export function addDevice(club, {label, via}, now, t = newToken()) {
    const id = randomId(8);
    club.tokens.push({
        hash: t.hash, kind: 'device', id, label, via,
        createdAt: iso(now), usedAt: iso(now), expiresAt: iso(now + DEVICE_MS),
    });
    let ended = null;
    const all = club.tokens.filter(isDevice);
    if (all.length > MAX_DEVICES) {
        // the oldest usedAt goes (the first of them on a tie, so never the new one)
        const drop = all.reduce((a, b) => (usedMs(b) < usedMs(a) ? b : a));
        ended = drop.label;
        club.tokens = club.tokens.filter(tk => tk !== drop);
    }
    return {token: t.token, id, ended};
}


export function deviceOfHash(club, hash) {
    return club.tokens.find(tk => isDevice(tk) && tk.hash === hash) ?? null;
}


// The device with this hash when it has not expired, else null. Nothing changes.
export function liveDevice(club, hash, now) {
    const d = deviceOfHash(club, hash);
    return d && !expired(d, now) ? d : null;
}


export function needsRenew(device, now) {
    return now - usedMs(device) >= RENEW_MS;
}


// usedAt = now and 30 days more. false when there is no live device with this hash.
export function renewDevice(club, hash, now) {
    const d = liveDevice(club, hash, now);
    if (!d) {
        return false;
    }
    d.usedAt = iso(now);
    d.expiresAt = iso(now + DEVICE_MS);
    return true;
}


// The device with this id, removed from the person; null when there is none.
export function endDevice(club, id) {
    const d = club.tokens.find(tk => isDevice(tk) && tk.id === id);
    if (!d) {
        return null;
    }
    club.tokens = club.tokens.filter(tk => tk !== d);
    return d;
}


// Ends every device but the one with this hash; returns how many ended.
export function endOtherDevices(club, keepHash) {
    const before = club.tokens.length;
    club.tokens = club.tokens.filter(tk => !isDevice(tk) || tk.hash === keepHash);
    return before - club.tokens.length;
}


export function endAllDevices(club) {
    const before = club.tokens.length;
    club.tokens = club.tokens.filter(tk => !isDevice(tk));
    return before - club.tokens.length;
}


// The live devices, the one used last first.
export function devicesOf(club, now) {
    return club.tokens.filter(tk => isDevice(tk) && !expired(tk, now)).sort((a, b) => usedMs(b) - usedMs(a));
}


// The devices that ran out (the sweep logs each, then dropExpired removes them).
export function expiredDevices(club, now) {
    return club.tokens.filter(tk => isDevice(tk) && expired(tk, now));
}
