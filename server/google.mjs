// Google as a way in (captain accounts spec "Signing in"; the Google design's "The round trip";
// register-simple: Continue with Google): OAuth/OpenID with the scopes `openid email profile` (the
// profile for the name it suggests on Create account) and `prompt=select_account` (a captain with several
// Google accounts picks one), off unless GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set
// (config.mjs, cfg.google) and the server has its PUBLIC_URL (the one fixed redirect URL
// <PUBLIC_URL>/google/back).
//   makeGoogle   the two calls to Google: the authorize URL the browser is sent to, and
//                identify(code): the code for an access token at Google's token endpoint, the token
//                for the account's subject (`sub`), address, whether Google has verified it, and its
//                name at the userinfo endpoint. The access token is used once and dropped: never
//                kept, never logged. Nothing else Google answers (the picture, the ID token) is read.
// The flows (the state, the cookie, the registrations) are discord.mjs makeDiscordFlows, shared by
// both ways; the routes are in ways-web.mjs.

// Each call to Google gives up after this long (as Discord's).
export const GOOGLE_TIMEOUT_MS = 10000;

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
// a Google subject: an opaque id of at most 255 printable ASCII characters (digits in practice)
const SUB_RE = /^[\x21-\x7e]{1,255}$/;
// what a browser may bring back as the code; Google's are about 70 characters
const CODE_MAX = 2048;


// Google did not answer as it should (a non-2xx, a timeout, a network error, an answer of the wrong
// shape). The message names the status or the error class only.
export class GoogleError extends Error {
    constructor(message) {
        super(message);
        this.name = 'GoogleError';
    }
}


// null when Google is off (no client id and secret, or no PUBLIC_URL); else {authorizeUrl(state),
// identify(code)}. cfg.google is the config's pair: `user` the client id, `pass` the client secret.
// `fetch` is replaced in tests.
export function makeGoogle({cfg, fetch = globalThis.fetch}) {
    if (!cfg?.google || !cfg.publicUrl) {
        return null;
    }
    const clientId = cfg.google.user;
    const secret = cfg.google.pass;
    const redirectUri = `${cfg.publicUrl}/google/back`;

    function authorizeUrl(state) {
        const q = [['response_type', 'code'], ['client_id', clientId], ['scope', 'openid email profile'], ['prompt', 'select_account'],
            ['state', state], ['redirect_uri', redirectUri]];
        return `${AUTHORIZE_URL}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
    }

    // One call: its JSON answer, or GoogleError.
    async function call(url, init) {
        let res;
        try {
            res = await fetch(url, {...init, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS)});
        } catch (e) {
            throw new GoogleError(`google: ${e?.name ?? 'error'}`);
        }
        if (!res.ok) {
            throw new GoogleError(`google: ${res.status}`);
        }
        try {
            return await res.json();
        } catch (e) {
            throw new GoogleError(`google: ${e?.name === 'SyntaxError' ? 'no JSON' : e?.name ?? 'error'}`);
        }
    }

    // The code from the return for {sub, email (null when Google gives none), verified (true only
    // for email_verified === true), name (Google's `name`, else null; as Google gives it:
    // people.mjs suggestedName cleans it)}. The picture is never read.
    async function identify(code) {
        if (typeof code !== 'string' || code === '' || code.length > CODE_MAX) {
            throw new GoogleError('google: no code');
        }
        const grant = await call(TOKEN_URL, {
            method: 'POST',
            headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'},
            body: new URLSearchParams({grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: secret}).toString(),
        });
        const access = grant !== null && typeof grant === 'object' ? grant.access_token : undefined;
        if (typeof access !== 'string' || access === '') {
            throw new GoogleError('google: no access token');
        }
        const me = await call(USERINFO_URL, {method: 'GET', headers: {authorization: `Bearer ${access}`, accept: 'application/json'}});
        if (me === null || typeof me !== 'object' || typeof me.sub !== 'string' || !SUB_RE.test(me.sub)) {
            throw new GoogleError('google: no subject');
        }
        const email = typeof me.email === 'string' && me.email !== '' ? me.email : null;
        const name = typeof me.name === 'string' && me.name !== '' ? me.name : null;
        return {sub: me.sub, email, verified: email !== null && me.email_verified === true, name};
    }

    return {authorizeUrl, identify};
}
