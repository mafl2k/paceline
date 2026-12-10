// The analyser pages' local web server: serves the pages (web/static/) and answers their small JSON requests by
// calling the data functions (data.mjs, pulls.mjs, ladder.mjs) over the stores of one data folder, opened per request.
// It listens on 127.0.0.1 only and answers only requests whose Host is 127.0.0.1:<port> or localhost:<port> (a page
// of another site, reached through a DNS name pointed at 127.0.0.1, gets 403). Its one write, POST /api/sections, also
// needs the token the server makes at start (sent in each HTML page as <meta name="analyser-token">) in
// X-Analyser-Token and a JSON body, which a form of another site cannot send. HTML is sent with the
// Content-Security-Policy CSP (no inline script or style, no request to another origin, never inside another site's
// frame, no <base>, a form posts only here). Nothing is cached: every answer reads the stores and races.json as they
// are now. No answer names the data folder's, the repository's or this checkout's path (data.mjs withoutPaths).
//
//   node tools/analyser/web/serve.mjs [--data <dir>] [--port <n>]
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_DATA} from '../ask.mjs';
import {PAGE_ELEMENTS, elementData, metaData, startData, withStores, withoutPaths} from './data.mjs';
import {ladderData, saveSections} from './ladder.mjs';
import {pullList, pullWindow} from './pulls.mjs';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(WEB, 'static');
// This checkout, where `next` and tags are looked up when a page names no repo.
const ROOT = path.resolve(WEB, '..', '..', '..');

export const DEFAULT_PORT = 8797;
const MAX_BODY = 1024 * 1024;
// The Content-Security-Policy of every HTML answer.
export const CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

// The file types served; any other file is a 404.
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
};
const JSON_TYPE = 'application/json; charset=utf-8';

// The pages: path -> file in static/.
const PAGE_OF = name => {
    if (name === 'pulls' || name === 'ladder') {
        return `${name}.html`;
    }
    return Object.hasOwn(PAGE_ELEMENTS, name) ? 'element.html' : null;
};


// A refusal the server makes itself, with its status; the message is sent as {error}.
class Refusal extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const notFound = () => new Refusal(404, 'not found');


function send(res, status, body, type) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    res.writeHead(status, {
        'Content-Type': type,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(type === TYPES['.html'] ? {'Content-Security-Policy': CSP} : {}),
    });
    res.end(buf);
}
const sendJson = (res, status, value) => send(res, status, JSON.stringify(value), JSON_TYPE);


// A static file by its path segments under the static folder dir (still URL-encoded): a file of a served type inside
// dir, else a 404. No segment may be empty, `.` or `..`, or hold a slash, backslash or NUL once decoded.
function staticFile(dir, segments) {
    if (!segments.length) {
        throw notFound();
    }
    const names = segments.map(s => {
        let name;
        try {
            name = decodeURIComponent(s);
        } catch {
            throw notFound();
        }
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
            throw notFound();
        }
        return name;
    });
    const file = path.join(dir, ...names);
    const type = TYPES[path.extname(file).toLowerCase()];
    if (!type) {
        throw notFound();
    }
    let real;
    try {
        real = fs.realpathSync(file);
    } catch {
        throw notFound();
    }
    const rel = path.relative(fs.realpathSync(dir), real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.statSync(real).isFile()) {
        throw notFound();
    }
    return {file: real, type};
}


// A file of static/ as sent: an HTML file with the token's meta right after its <head>.
function fileBody({file, type}, token) {
    const buf = fs.readFileSync(file);
    if (type !== TYPES['.html']) {
        return buf;
    }
    const text = buf.toString('utf8');
    const at = text.search(/<head>/i);
    if (at < 0) {
        throw new Error(`${path.basename(file)} has no <head>`);
    }
    const end = at + '<head>'.length;
    return `${text.slice(0, end)}<meta name="analyser-token" content="${token}">${text.slice(end)}`;
}


// The query's parameters as the data functions take them: strings, absent ones undefined (the functions' defaults).
function params(search) {
    const str = name => search.get(name) ?? undefined;
    const int = name => {
        const v = search.get(name);
        if (v === null) {
            return undefined;
        }
        if (!/^-?\d+$/.test(v) || !Number.isSafeInteger(Number(v))) {
            throw new Refusal(400, `${name} must be a whole number`);
        }
        return Number(v);
    };
    const filter = () => {
        const v = search.get('filter');
        if (v === null) {
            return undefined;
        }
        if (v !== 'all' && v !== 'false') {
            throw new Refusal(400, 'filter must be all or false');
        }
        return v;
    };
    return {str, int, filter};
}


// The GET API routes: name -> (stores, params, {dataDir, repo}) => answer.
const API = {
    meta: (s, p, o) => metaData(s, {repo: o.repo}),
    start: (s, p, o) => startData(s, {a: p.str('a'), b: p.str('b'), ...o}),
    element: (s, p, o) => elementData(s, {element: p.str('element'), race: p.str('race'), view: p.str('view'), a: p.str('a'),
                                          b: p.str('b'), fromS: p.int('from'), toS: p.int('to'), ...o}),
    pulls: (s, p, o) => pullList(s, {race: p.str('race'), view: p.str('view'), a: p.str('a'), b: p.str('b'),
                                     filter: p.filter(), ...o}),
    pull: (s, p, o) => pullWindow(s, {race: p.str('race'), view: p.str('view'), a: p.str('a'), b: p.str('b'), i: p.int('i'), ...o}),
    ladder: (s, p) => ladderData(s, {race: p.str('race')}),
};


// What a data function threw, as a 400: its message, with the data folder's, the repository's and this checkout's paths
// left out (withoutPaths: a store's message names its file by its full path, it is sent relative to the data folder).
// Errors of other kinds (a TypeError and the like) are bugs, not refusals, and go on as unexpected.
function queryError(e, opts) {
    if (e instanceof Refusal) {
        return e;
    }
    if (e instanceof Error && e.constructor !== Error) {
        return e;
    }
    return new Refusal(400, withoutPaths(e instanceof Error ? e.message : e, opts));
}
function query(fn, opts) {
    try {
        return fn();
    } catch (e) {
        throw queryError(e, opts);
    }
}


// The request's body, at most MAX_BODY bytes (more: the rest is read and dropped, then 413).
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', c => {
            size += c.length;
            if (size <= MAX_BODY) {
                chunks.push(c);
            }
        });
        req.on('end', () => (size > MAX_BODY ? reject(new Refusal(413, 'the body is over 1 MB'))
                                             : resolve(Buffer.concat(chunks).toString('utf8'))));
        req.on('error', reject);
        // A client that goes away mid-body: nothing is answered (and nothing logged as a fault).
        req.on('close', () => {
            if (!req.complete) {
                reject(new Refusal(400, 'the body was cut off'));
            }
        });
    });
}


const tokenOk = (sent, token) => {
    if (typeof sent !== 'string') {
        return false;
    }
    const a = Buffer.from(sent);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const mediaType = v => String(v ?? '').split(';')[0].trim().toLowerCase();


// Starts the server on 127.0.0.1:port (0: any free port) for the data folder dataDir, engines named in repo (default
// this checkout). staticDir: the folder the pages are served from, for tests only (a copy they may add files to; never
// a command-line flag); default web/static. Resolves with {port, token, close()} once it listens; close() resolves once
// it has stopped.
export function startServer({dataDir = DEFAULT_DATA, repo = ROOT, port = DEFAULT_PORT, staticDir = STATIC} = {}) {
    const opts = {dataDir: path.resolve(dataDir), repo};
    const pagesDir = path.resolve(staticDir);
    const token = crypto.randomBytes(24).toString('hex');
    let hosts = null;

    async function handle(req, res) {
        const host = String(req.headers.host ?? '').toLowerCase();
        if (!hosts.includes(host)) {
            throw new Refusal(403, 'forbidden host');
        }
        if (req.method === 'POST' && (!tokenOk(req.headers['x-analyser-token'], token)
                                      || mediaType(req.headers['content-type']) !== 'application/json')) {
            throw new Refusal(403, 'a POST needs the page\'s token and a JSON body');
        }
        const url = req.url ?? '';
        const q = url.indexOf('?');
        const pathname = q < 0 ? url : url.slice(0, q);
        const search = new URLSearchParams(q < 0 ? '' : url.slice(q + 1));
        const parts = pathname.split('/').slice(1);

        if (req.method === 'POST') {
            if (pathname !== '/api/sections') {
                throw notFound();
            }
            const text = await readBody(req);
            let body;
            try {
                body = JSON.parse(text);
            } catch {
                throw new Refusal(400, 'the body is not valid JSON');
            }
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                throw new Refusal(400, 'the body must be an object {race, sections, aligner}');
            }
            const result = query(() => saveSections({dataDir: opts.dataDir, race: body.race, sections: body.sections,
                                                     aligner: body.aligner ?? null, base: body.base}), opts);
            if (typeof result.rescoreError === 'string') {
                result.rescoreError = withoutPaths(result.rescoreError, opts);
            }
            sendJson(res, 200, result);
            return;
        }
        if (req.method !== 'GET') {
            throw notFound();
        }
        if (pathname === '/') {
            send(res, 200, fileBody(staticFile(pagesDir, ['start.html']), token), TYPES['.html']);
            return;
        }
        if (parts[0] === 'e' && parts.length === 2) {
            const file = PAGE_OF(parts[1]);
            if (!file) {
                throw notFound();
            }
            send(res, 200, fileBody(staticFile(pagesDir, [file]), token), TYPES['.html']);
            return;
        }
        if (parts[0] === 'static') {
            const f = staticFile(pagesDir, parts.slice(1));
            send(res, 200, fileBody(f, token), f.type);
            return;
        }
        if (parts[0] === 'api' && parts.length === 2 && Object.hasOwn(API, parts[1])) {
            const p = params(search);
            const result = query(() => withStores(opts.dataDir, stores => API[parts[1]](stores, p, opts)), opts);
            sendJson(res, 200, result);
            return;
        }
        throw notFound();
    }

    const server = http.createServer((req, res) => {
        handle(req, res).catch(e => {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            if (e instanceof Refusal) {
                sendJson(res, e.status, {error: e.message});
                return;
            }
            const where = (req.url ?? '').split('?')[0];
            console.error(`analyser: internal error on ${req.method} ${where}: ${String(e?.message ?? e).split('\n')[0]}`);
            sendJson(res, 500, {error: 'internal error'});
        });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            const real = server.address().port;
            hosts = [`127.0.0.1:${real}`, `localhost:${real}`];
            resolve({
                port: real,
                token,
                close: () => new Promise(done => {
                    server.close(() => done());
                    server.closeAllConnections();
                }),
            });
        });
    });
}


// The command line: --data <dir>, --port <n>.
function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const value = argv[i + 1];
        if (arg === '--data' && value !== undefined) {
            out.dataDir = value;
            i++;
        } else if (arg === '--port' && value !== undefined) {
            if (!/^\d+$/.test(value) || Number(value) > 65535) {
                throw new Error(`--port must be a port number, 0 to 65535, not ${JSON.stringify(value)}`);
            }
            out.port = Number(value);
            i++;
        } else {
            throw new Error(`unknown argument ${JSON.stringify(arg)}: serve.mjs [--data <dir>] [--port <n>]`);
        }
    }
    return out;
}


const isMain = (() => {
    try {
        return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
})();

if (isMain) {
    try {
        const {port} = await startServer(parseArgs(process.argv.slice(2)));
        console.log(`analyser: http://127.0.0.1:${port}/`);
    } catch (e) {
        console.error(`analyser: ${e?.message ?? e}`);
        process.exitCode = 1;
    }
}
