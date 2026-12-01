// Sign in with Discord (device sign-in spec, "Discord"): OAuth with the scopes `identify email`, off
// unless DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET are set (config.mjs, cfg.discord) and the
// server has its PUBLIC_URL (the one fixed redirect URL <PUBLIC_URL>/discord/back).
//   makeDiscord       the two calls to Discord: the authorize URL the browser is sent to, and
//                     identify(code): the code for an access token, the token for the user's id, address
//                     and whether Discord has verified it. The access token is used once and dropped:
//                     never kept, never logged.
//   makeDiscordFlows  the flows in memory (a restart ends them), for both ways (Discord and Google,
//                     google.mjs: one store, one cookie, one cap): the state of each start (10
//                     minutes, once, at most 200), with the way it went to (`provider`), and the
//                     verified registrations waiting for the register form.
// The routes are in ways-web.mjs.
import {newToken, tokenHash, TOKEN_RE} from './ids.mjs';

// The state of a flow travels in this cookie (10 minutes) and must come back as the `state` of the
// return, so a forged return signs in nobody.
export const DC_COOKIE = '__Host-pl_dc';
export const FLOW_MS = 10 * 60 * 1000;
export const FLOWS_MAX = 200;
// What a start is for: Sign in (the person with that Discord or Google account), Register (a new
// person and club), Create (a new person from an invite page, without a club: Join follows on the
// invite page), Link (the signed-in person adds the way to its account). The routes are in
// ways-web.mjs.
export const PURPOSES = new Set(['signin', 'register', 'create', 'link']);
// The ways a flow can go to (ways-web.mjs PROVIDERS).
export const FLOW_PROVIDERS = new Set(['discord', 'google']);
// Each call to Discord gives up after this long.
export const DISCORD_TIMEOUT_MS = 10000;

const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const ME_URL = 'https://discord.com/api/users/@me';
// a Discord user id: a snowflake, a number written as a string
const ID_RE = /^\d{1,20}$/;
// what a browser may bring back as the code; Discord's are about 30 characters
const CODE_MAX = 512;


// Discord did not answer as it should (a non-2xx such as its rate limit, a timeout, a network error,
// an answer of the wrong shape). The message names the status or the error class only.
export class DiscordError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DiscordError';
    }
}


// null when Discord is off (no client id and secret, or no PUBLIC_URL); else {authorizeUrl(state),
// identify(code)}. cfg.discord is the config's pair: `user` the client id, `pass` the client secret.
// `fetch` is replaced in tests.
export function makeDiscord({cfg, fetch = globalThis.fetch}) {
    if (!cfg?.discord || !cfg.publicUrl) {
        return null;
    }
    const clientId = cfg.discord.user;
    const secret = cfg.discord.pass;
    const redirectUri = `${cfg.publicUrl}/discord/back`;

    function authorizeUrl(state) {
        const q = [['response_type', 'code'], ['client_id', clientId], ['scope', 'identify email'], ['state', state], ['redirect_uri', redirectUri]];
        return `${AUTHORIZE_URL}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
    }

    // One call: its JSON answer, or DiscordError.
    async function call(url, init) {
        let res;
        try {
            res = await fetch(url, {...init, signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS)});
        } catch (e) {
            throw new DiscordError(`discord: ${e?.name ?? 'error'}`);
        }
        if (!res.ok) {
            throw new DiscordError(`discord: ${res.status}`);
        }
        try {
            return await res.json();
        } catch (e) {
            throw new DiscordError(`discord: ${e?.name === 'SyntaxError' ? 'no JSON' : e?.name ?? 'error'}`);
        }
    }

    // The code from the return for {id, email (null when Discord gives none), verified (true only
    // for an address Discord has verified)}.
    async function identify(code) {
        if (typeof code !== 'string' || code === '' || code.length > CODE_MAX) {
            throw new DiscordError('discord: no code');
        }
        const grant = await call(TOKEN_URL, {
            method: 'POST',
            headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'},
            body: new URLSearchParams({grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: secret}).toString(),
        });
        const access = grant !== null && typeof grant === 'object' ? grant.access_token : undefined;
        if (typeof access !== 'string' || access === '') {
            throw new DiscordError('discord: no access token');
        }
        const me = await call(ME_URL, {method: 'GET', headers: {authorization: `Bearer ${access}`, accept: 'application/json'}});
        if (me === null || typeof me !== 'object' || typeof me.id !== 'string' || !ID_RE.test(me.id)) {
            throw new DiscordError('discord: no user id');
        }
        const email = typeof me.email === 'string' && me.email !== '' ? me.email : null;
        return {id: me.id, email, verified: email !== null && me.verified === true};
    }

    return {authorizeUrl, identify};
}


// The flows and registrations of both ways, by the sha256 of their plain value, oldest first. `now`
// is ms.
export function makeDiscordFlows() {
    const flows = new Map();          // hash(state) -> {provider, purpose, pid, back, next, name, expires}
    const registrations = new Map();  // hash(token) -> {provider, key, email, expires}

    const sweepOne = (m, now) => {
        let n = 0;
        for (const [h, v] of [...m]) {
            if (now >= v.expires) {
                m.delete(h);
                n++;
            }
        }
        return n;
    };
    const cap = m => {
        while (m.size > FLOWS_MAX) {
            m.delete(m.keys().next().value);
        }
    };
    const hashOf = v => (typeof v === 'string' && TOKEN_RE.test(v) ? tokenHash(v) : null);
    const way = provider => {
        if (!FLOW_PROVIDERS.has(provider)) {
            throw new TypeError(`unknown way: ${provider}`);
        }
        return provider;
    };

    // A new flow to `provider` ('discord' by default, or 'google') for `purpose` (and for a link the
    // person `pid` who starts it and the page `back` it returns to; for a sign-in or a Create account
    // from an invite `next`, the invite page /i/<token> the browser goes to once signed in: the caller
    // checks it; for a Create account `name`, the "Your name" typed, cleaned by the caller); its
    // state, for the cookie and the provider.
    function start({provider = 'discord', purpose, pid = null, back = null, next = null, name = null, now}) {
        if (!PURPOSES.has(purpose)) {
            throw new TypeError(`unknown purpose: ${purpose}`);
        }
        way(provider);
        sweepOne(flows, now);
        const {token, hash} = newToken();
        flows.set(hash, {provider, purpose, pid, back, next, name, expires: now + FLOW_MS});
        cap(flows);
        return token;
    }

    // The flow of `state`, once: {provider, purpose, pid, back, next, name}, or null (unknown, taken,
    // or expired).
    function take(state, now) {
        const h = hashOf(state);
        const f = h === null ? undefined : flows.get(h);
        if (f === undefined) {
            return null;
        }
        flows.delete(h);
        return now < f.expires ? {provider: f.provider, purpose: f.purpose, pid: f.pid, back: f.back, next: f.next, name: f.name} : null;
    }

    // A verified address of `provider` waiting for the register form, with that way's account
    // (`key`: Discord's user id or Google's sub): its token, for 10 minutes.
    function putRegistration({provider = 'discord', key, email, now}) {
        way(provider);
        sweepOne(registrations, now);
        const {token, hash} = newToken();
        registrations.set(hash, {provider, key, email, expires: now + FLOW_MS});
        cap(registrations);
        return token;
    }

    // The registration of `token` while it lasts, {provider, key, email}, else null. Nothing changes.
    function getRegistration(token, now) {
        const h = hashOf(token);
        const r = h === null ? undefined : registrations.get(h);
        return r !== undefined && now < r.expires ? {provider: r.provider, key: r.key, email: r.email} : null;
    }

    // The registration of `token` is used (the club is started): it goes. true when there was one.
    function dropRegistration(token) {
        const h = hashOf(token);
        return h !== null && registrations.delete(h);
    }

    return {
        start, take, putRegistration, getRegistration, dropRegistration,
        sweep: now => sweepOne(flows, now) + sweepOne(registrations, now),
        size: () => flows.size + registrations.size,
    };
}
