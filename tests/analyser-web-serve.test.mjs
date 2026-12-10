// Run with: node --test tests/analyser-web-serve.test.mjs
// The analyser pages' local web server (tools/analyser/web/serve.mjs) over the made-up data folder: two runs made once
// with this checkout as the engine (engineDirOf), engines named in a temp git repo (tag v9.9.9, branch next, which has
// no run). Requests go through node:http, not fetch: fetch drops a Host header it is given and folds `..` out of a
// path, so neither the Host check nor the static path check could be seen with it. node:sqlite prints an
// ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {CSP, startServer} from '../tools/analyser/web/serve.mjs';
import {PAGE_ELEMENTS, RACES_UNREADABLE} from '../tools/analyser/web/data.mjs';
import {importAll} from '../tools/analyser/inputs.mjs';
import {runIdentity} from '../tools/analyser/runs.mjs';
import {LADDER_VERSION} from '../tools/race-ref/ladder.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SERVE = path.join(ROOT, 'tools', 'analyser', 'web', 'serve.mjs');
const STATIC = path.join(ROOT, 'tools', 'analyser', 'web', 'static');
// The checked-in pages' files, before any test: no test may add, change or remove one (files made for a test go into
// a copy, served by a second server through startServer's staticDir).
const listFiles = dir => fs.readdirSync(dir, {recursive: true}).map(String).sort()
    .map(f => [f, fs.statSync(path.join(dir, f)).isFile() ? sha(path.join(dir, f)) : 'dir']);
const sha = file => fs.readFileSync(file).toString('base64');
const STATIC_BEFORE = listFiles(STATIC);
const engineDirOf = () => ROOT;

const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// A temp git repo the engines are named in: the tag v9.9.9 on the first commit, the branch next on the second.
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-serve-repo-'));
    made.push(dir);
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'one.txt'), 'one\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    git(dir, 'tag', 'v9.9.9');
    fs.writeFileSync(path.join(dir, 'two.txt'), 'two\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'second');
    git(dir, 'branch', 'next');
    return dir;
}
const repo = makeRepo();

// Race X1 with a hand section, and a race note and a recording note that name people: they must never be sent.
const RACE_NOTE = 'race note Zelda Z';
const REC_NOTE = 'recording note Yorick Y';
const data = makeDataDir({extra: {chaosUntilS: 60, note: RACE_NOTE,
                                  recordings: [{file: `X1/${REC_A}`, note: REC_NOTE}, 'X1/b.jsonl.gz'],
                                  sections: [{kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'}]}});
made.push(data.dir);
const dataDir = data.dir;
const RACES = path.join(dataDir, 'races.json');

const A = 'v9.9.9';
const B = 'v9.9.9|gaps.GAP_ON_M=2';
let server = null;
let port = null;
// The second server: the same data, its pages from a temp copy of static/ (pagesDir) the tests may add files to.
let pages = null;
let pagesDir = null;

test.before(async () => {
    importAll({dataDir});
    assert.equal((await runIdentity(A, {dataDir, engineDirOf, views: 'all'})).id, 1);
    assert.equal((await runIdentity(B, {dataDir, engineDirOf, views: 'all'})).id, 2);
    server = await startServer({dataDir, repo, port: 0});
    port = server.port;
    pagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-serve-static-'));
    made.push(pagesDir);
    fs.cpSync(STATIC, pagesDir, {recursive: true});
    pages = await startServer({dataDir, repo, port: 0, staticDir: pagesDir});
});
test.after(() => server?.close());
test.after(() => pages?.close());

// One request over node:http, sent as given (path not normalised, Host as given): {status, headers, text, json}.
function request(pathname, {method = 'GET', headers = {}, body = null, port: to = port, host = `127.0.0.1:${to}`} = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({host: '127.0.0.1', port: to, method, path: pathname, headers: {Host: host, ...headers}}, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json;
                try {
                    json = JSON.parse(text);
                } catch {
                    json = undefined;
                }
                resolve({status: res.statusCode, headers: res.headers, text, json});
            });
        });
        req.on('error', reject);
        if (body !== null) {
            req.write(body);
        }
        req.end();
    });
}
const get = (pathname, opts) => request(pathname, opts);
const post = (body, headers = {}) => request('/api/sections', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {'Content-Type': 'application/json', 'X-Analyser-Token': server.token, ...headers},
});
const q = params => new URLSearchParams(params).toString();
const backups = () => fs.readdirSync(dataDir).filter(f => f.startsWith('races.') && f !== 'races.json');

const leaks = () => [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', RACE_NOTE, REC_NOTE, dataDir, path.basename(dataDir),
                     repo, path.basename(repo), ROOT];
// A request to the second server (pages from the temp copy).
const getPages = p => get(p, {port: pages.port});
const noLeak = (what, r) => {
    for (const s of leaks()) {
        assert.ok(!r.text.includes(s), `${what} holds ${s}`);
    }
};


test('serve: listens on 127.0.0.1 only', async () => {
    assert.ok(Number.isInteger(port) && port > 0);
    assert.equal((await get('/api/meta')).status, 200);
    const refused = address => new Promise(resolve => {
        const s = net.connect({host: address, port}, () => {
            s.destroy();
            resolve(false);
        });
        s.on('error', () => resolve(true));
    });
    assert.ok(await refused('::1'), 'answers on ::1');
    const lan = Object.values(os.networkInterfaces()).flat().filter(i => i && !i.internal && i.family === 'IPv4');
    for (const i of lan) {
        assert.ok(await refused(i.address), `answers on ${i.address}`);
    }
});

test('serve: a foreign Host is refused with 403, on every kind of route; localhost:<port> is let in', async () => {
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `localhost.evil.example:${port}`,
                        `127.0.0.1:${port}.evil.example`, `[::1]:${port}`]) {
        for (const p of ['/api/meta', '/', '/e/countdown', '/static/start.html', '/nothing']) {
            const r = await get(p, {host});
            assert.equal(r.status, 403, `${host} ${p}`);
            assert.equal(r.headers['cache-control'], 'no-store');
            assert.ok(!r.text.includes(server.token), `${host} ${p} holds the token`);
        }
        const r = await request('/api/sections', {method: 'POST', host, body: '{}',
                                                  headers: {'Content-Type': 'application/json', 'X-Analyser-Token': server.token}});
        assert.equal(r.status, 403);
    }
    // No Host, or an empty one (node:http would fill one in, so over a plain socket): never answered.
    for (const head of ['GET /api/meta HTTP/1.1\r\nConnection: close\r\n\r\n', 'GET / HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n',
                        'GET /api/meta HTTP/1.0\r\n\r\n']) {
        const answer = await new Promise((resolve, reject) => {
            let out = '';
            const s = net.connect({host: '127.0.0.1', port}, () => s.write(head));
            s.on('data', c => {
                out += c;
            });
            s.on('end', () => resolve(out));
            s.on('error', reject);
        });
        assert.match(answer, /^HTTP\/1\.[01] (400|403) /, JSON.stringify(head));
        assert.ok(!answer.includes(server.token));
    }
    assert.equal((await get('/api/meta', {host: `localhost:${port}`})).status, 200);
    assert.equal((await get('/api/meta', {host: `LOCALHOST:${port}`})).status, 200);
    assert.equal((await get('/', {host: `localhost:${port}`})).status, 200);
});

test('serve: a POST without the token or as a form is refused, races.json untouched', async () => {
    const before = sha(RACES);
    const had = backups();
    const body = JSON.stringify({race: 'X1', sections: [], aligner: null});
    const refusals = [
        {'Content-Type': 'application/json'},
        {'Content-Type': 'application/json', 'X-Analyser-Token': 'wrong'},
        {'Content-Type': 'application/json', 'X-Analyser-Token': `${server.token}x`},
        {'Content-Type': 'application/json', 'X-Analyser-Token': ''},
        {'Content-Type': 'application/x-www-form-urlencoded', 'X-Analyser-Token': server.token},
        {'Content-Type': 'text/plain', 'X-Analyser-Token': server.token},
        {'Content-Type': 'multipart/form-data; boundary=x', 'X-Analyser-Token': server.token},
        {'X-Analyser-Token': server.token},
    ];
    for (const headers of refusals) {
        const r = await request('/api/sections', {method: 'POST', body, headers});
        assert.equal(r.status, 403, JSON.stringify(headers));
        assert.equal(typeof r.json?.error, 'string');
    }
    // Over 1 MB, not JSON, not an object, bad sections: refused before anything is written.
    assert.equal((await post(`{"race":"X1","pad":"${'x'.repeat(1024 * 1024)}"}`)).status, 413);
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post('[1]')).status, 400);
    const bad = await post({race: 'X1', sections: [{kind: 'hill', fromS: 50, toS: 40, source: 'hand'}]});
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /^race X1/);
    // A GET to the POST route and a POST to a GET route are no routes.
    assert.equal((await get('/api/sections')).status, 404);
    assert.equal((await request('/api/meta', {method: 'POST', body: '{}',
                                              headers: {'Content-Type': 'application/json', 'X-Analyser-Token': server.token}})).status, 404);
    assert.equal(sha(RACES), before);
    assert.deepEqual(backups(), had);
});

test('serve: a POST with the token as JSON (charset too) saves the sections and answers saveSections\' result', async () => {
    const sections = [{kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'},
                      {kind: 'downhill', fromS: 300, toS: 330, source: 'proposed'}];
    const r = await post({race: 'X1', sections, aligner: LADDER_VERSION}, {'Content-Type': 'application/json; charset=utf-8'});
    assert.equal(r.status, 200, r.text);
    assert.match(r.headers['content-type'], /^application\/json; charset=utf-8$/);
    assert.deepEqual(r.json.sections.map(s => [s.kind, s.fromS, s.toS, s.source]),
                     [['hill', 200, 260, 'hand'], ['downhill', 300, 330, 'proposed']]);
    assert.ok(r.json.rescored);
    const race = JSON.parse(fs.readFileSync(RACES, 'utf8'))[0];
    assert.equal(race.sectionsAligner, LADDER_VERSION);
    assert.equal(race.note, RACE_NOTE);
    noLeak('the save', r);
    // Back to the one hand section, for the tests after this one.
    assert.equal((await post({race: 'X1', sections: [sections[0]]})).status, 200);
});

test('serve: /static/../ and unknown routes are 404', async () => {
    const missing = ['/static/../data.mjs', '/static/../serve.mjs', '/static/%2e%2e/data.mjs', '/static/%2E%2E%2Fdata.mjs',
                     '/static/..%2fdata.mjs', '/static/..%5cdata.mjs', '/static//etc/passwd', '/static/%2fetc%2fpasswd',
                     `/static/${encodeURIComponent(path.join(ROOT, 'package.json'))}`, '/static/', '/static', '/static/./start.html',
                     '/static/nope.html', '/static/%zz', '/static/start.html%00.js',
                     '/e/nothing', '/e/', '/e', '/e/countdown/x', '/e/__proto__', '/e/constructor', '/e/hasOwnProperty',
                     '/api/nothing', '/api/', '/api', '/api/meta/x', '/nothing', '/index.html', '/data.mjs', '/serve.mjs', '//'];
    for (const p of missing) {
        const r = await get(p);
        assert.equal(r.status, 404, p);
        assert.equal(r.headers['cache-control'], 'no-store', p);
        assert.ok(!r.text.includes('"type": "module"') && !r.text.includes('root:'), `${p} served a file`);
    }
    // A file of a type the server does not serve, inside the static folder, is not served either.
    const odd = path.join(pagesDir, 'serve-test-odd.json');
    fs.writeFileSync(odd, '{}');
    try {
        assert.equal((await getPages('/static/serve-test-odd.json')).status, 404);
        assert.equal((await getPages('/static/start.html')).status, 200, 'the copy serves');
    } finally {
        fs.rmSync(odd);
    }
});

test('serve: the pages are static/*.html with the token in a meta after <head>; static files with their types', async () => {
    const pages = {'/': 'start.html', '/e/pulls': 'pulls.html', '/e/ladder': 'ladder.html',
                   ...Object.fromEntries(Object.keys(PAGE_ELEMENTS).map(e => [`/e/${e}`, 'element.html']))};
    assert.ok(/^[0-9a-f]{32,}$/.test(server.token));
    for (const [p, file] of Object.entries(pages)) {
        const r = await get(p);
        assert.equal(r.status, 200, p);
        assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
        assert.equal(r.headers['cache-control'], 'no-store');
        const disk = fs.readFileSync(path.join(ROOT, 'tools', 'analyser', 'web', 'static', file), 'utf8');
        assert.ok(!disk.includes('analyser-token'), `${file} on disk holds a token`);
        const meta = `<meta name="analyser-token" content="${server.token}">`;
        assert.equal(r.text, disk.replace(/<head>/i, m => `${m}${meta}`), p);
        assert.match(r.text, new RegExp(`<head>${meta}`));
    }
    const served = await get('/static/start.html');
    assert.equal(served.status, 200);
    assert.ok(served.text.includes(server.token));
    // .js, .css and .svg with their types (files made for the test, in the copy).
    const dir = pagesDir;
    const tmp = {'serve-test.js': ['export const x = 1;\n', 'text/javascript; charset=utf-8'],
                 'serve-test.css': ['body {}\n', 'text/css; charset=utf-8'],
                 'serve-test.svg': ['<svg xmlns="http://www.w3.org/2000/svg"/>\n', 'image/svg+xml']};
    try {
        for (const [name, [text]] of Object.entries(tmp)) {
            fs.writeFileSync(path.join(dir, name), text);
        }
        for (const [name, [text, type]] of Object.entries(tmp)) {
            assert.equal((await get(`/static/${name}`)).status, 404, `${name}: the default server serves web/static, not the copy`);
            const r = await getPages(`/static/${name}`);
            assert.equal(r.status, 200, name);
            assert.equal(r.headers['content-type'], type);
            assert.equal(r.headers['cache-control'], 'no-store');
            assert.equal(r.text, text);
        }
    } finally {
        for (const name of Object.keys(tmp)) {
            fs.rmSync(path.join(dir, name), {force: true});
        }
    }
});

test('serve: every HTML page is sent with the Content-Security-Policy; JSON and scripts without one', async () => {
    assert.equal(CSP, "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const htmlPages = ['/', '/e/pulls', '/e/ladder', '/static/start.html', '/static/element.html',
                       ...Object.keys(PAGE_ELEMENTS).map(e => `/e/${e}`)];
    for (const p of htmlPages) {
        const r = await get(p);
        assert.equal(r.status, 200, p);
        assert.equal(r.headers['content-security-policy'],
                     "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", p);
    }
    for (const p of ['/api/meta', '/static/lib/time.js', '/static/style.css']) {
        const r = await get(p);
        assert.equal(r.status, 200, p);
        assert.equal(r.headers['content-security-policy'], undefined, p);
    }
});

test('serve: an unexpected error is 500 {error: \'internal error\'} with one line on the console', async () => {
    // An HTML file without <head> cannot get its token: a fault of the server's files, not of the request.
    const file = path.join(pagesDir, 'serve-test-nohead.html');
    fs.writeFileSync(file, '<!doctype html><p>no head</p>\n');
    const said = [];
    const was = console.error;
    console.error = (...args) => said.push(args.join(' '));
    try {
        const r = await getPages('/static/serve-test-nohead.html?x=1');
        assert.equal(r.status, 500);
        assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.deepEqual(r.json, {error: 'internal error'});
    } finally {
        console.error = was;
        fs.rmSync(file, {force: true});
    }
    assert.equal(said.length, 1);
    assert.ok(!said[0].includes('\n'));
    assert.match(said[0], /^analyser: internal error on GET \/static\/serve-test-nohead\.html: /);
});

test('serve: the JSON routes answer the data functions\' results; bad parameters are 400 {error}', async () => {
    const meta = await get('/api/meta');
    assert.equal(meta.status, 200);
    assert.equal(meta.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(meta.headers['cache-control'], 'no-store');
    assert.deepEqual(meta.json.defaults, {a: 'v0.2.13', b: 'next'});
    assert.deepEqual(meta.json.runs.map(r => r.id), [1, 2]);
    assert.deepEqual(meta.json.elements, Object.keys(PAGE_ELEMENTS));

    // No a/b: the defaults, which have no run here (v0.2.13 none, next's head none).
    const start = await get('/api/start');
    assert.equal(start.status, 200);
    assert.match(start.json.A.error, /v0\.2\.13/);
    assert.match(start.json.B.error, /next/);
    const both = await get(`/api/start?${q({a: A, b: B})}`);
    assert.deepEqual([both.json.A.id, both.json.B.id], [1, 2]);

    const el = await get(`/api/element?${q({element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2', from: '10', to: '19'})}`);
    assert.equal(el.status, 200, el.text);
    assert.deepEqual([el.json.fromS, el.json.toS, el.json.A.run.id, el.json.B.run.id], [10, 19, 1, 2]);
    assert.equal(el.json.A.out.pul.length, 10);
    const whole = await get(`/api/element?${q({element: 'rider', race: 'X1'})}`);
    assert.equal(whole.status, 200);
    assert.equal(whole.json.view, 'X1a');
    assert.equal(whole.json.fromS, 0);

    const list = await get(`/api/pulls?${q({race: 'X1', view: 'X1a', a: '#1', b: '#2'})}`);
    assert.equal(list.status, 200);
    assert.equal(list.json.turns.length, 8);
    const only = await get(`/api/pulls?${q({race: 'X1', view: 'X1a', a: '#1', b: '#2', filter: 'false'})}`);
    assert.equal(only.status, 200);
    assert.ok(only.json.turns.length <= 8);
    const one = await get(`/api/pull?${q({race: 'X1', view: 'X1a', a: '#1', b: '#2', i: '1'})}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.i, 1);
    const ladder = await get('/api/ladder?race=X1');
    assert.equal(ladder.status, 200);
    assert.equal(ladder.json.version, LADDER_VERSION);

    const bad = [
        `/api/element?${q({element: 'countdown', race: 'X1', from: '1.5'})}`,
        `/api/element?${q({element: 'countdown', race: 'X1', from: 'x'})}`,
        `/api/element?${q({element: 'countdown', race: 'X1', to: ''})}`,
        `/api/element?${q({element: 'countdown', race: 'X1', from: '1e3'})}`,
        `/api/pull?${q({race: 'X1', view: 'X1a', i: 'one'})}`,
        `/api/pull?${q({race: 'X1', view: 'X1a'})}`,
        `/api/pulls?${q({race: 'X1', view: 'X1a', filter: 'true'})}`,
        // Errors of the query functions, with their messages.
        `/api/element?${q({element: 'nope', race: 'X1'})}`,
        `/api/element?${q({element: 'countdown', race: 'X9'})}`,
        `/api/element?${q({element: 'countdown', race: 'X1', from: '20', to: '10'})}`,
        `/api/pull?${q({race: 'X1', view: 'X1a', i: '99'})}`,
        '/api/ladder?race=X9',
        '/api/ladder',
    ];
    for (const p of bad) {
        const r = await get(p);
        assert.equal(r.status, 400, `${p}: ${r.text}`);
        assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.deepEqual(Object.keys(r.json), ['error']);
        assert.ok(r.json.error.length > 0);
        assert.ok(!/\n\s+at /.test(r.json.error), `${p} answers a stack`);
        noLeak(p, r);
    }
    assert.match((await get(`/api/element?${q({element: 'countdown', race: 'X9'})}`)).json.error, /no race X9/);
});

test('serve: a data folder without stores answers 400 with the store\'s name, not the folder\'s path', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-serve-empty-'));
    made.push(empty);
    const other = await startServer({dataDir: empty, repo, port: 0});
    try {
        const r = await request('/api/meta', {host: `127.0.0.1:${other.port}`, port: other.port});
        assert.equal(r.status, 400);
        assert.match(r.json.error, /^race-inputs\.sqlite does not exist/);
        assert.ok(!r.text.includes(empty) && !r.text.includes(path.basename(empty)), r.text);
    } finally {
        await other.close();
    }
});

test('serve: races.json edited between requests shows in the next answer', async () => {
    const text = fs.readFileSync(RACES, 'utf8');
    const ask = async () => (await get(`/api/start?${q({a: 'base', b: '#2'})}`)).json;
    try {
        assert.match((await ask()).A.error, /unknown run "base"/);
        fs.writeFileSync(RACES, JSON.stringify({races: JSON.parse(text), references: [{name: 'base', run: '#1'}]}, null, 2));
        assert.equal((await ask()).A.id, 1);
        fs.writeFileSync(RACES, '{');
        assert.equal((await ask()).A.error, RACES_UNREADABLE);
        assert.equal((await get(`/api/start?${q({a: 'base', b: '#2'})}`)).status, 200);
        // A save refused while races.json cannot be read, with the fixed message.
        const r = await post({race: 'X1', sections: []});
        assert.equal(r.status, 400);
        assert.equal(r.json.error, RACES_UNREADABLE);
    } finally {
        fs.writeFileSync(RACES, text);
    }
    assert.match((await ask()).A.error, /unknown run "base"/);
});

test('serve: no response of any route holds a fixture name, id or file name', async () => {
    const answers = [];
    const take = async p => {
        const r = await get(p);
        assert.equal(r.status, 200, `${p}: ${r.text.slice(0, 200)}`);
        answers.push([p, r]);
        return r;
    };
    const meta = await take('/api/meta');
    const views = meta.json.races.find(r => r.key === 'X1').views.map(v => v.id);
    assert.ok(views.length >= 3);
    assert.ok(meta.json.races.find(r => r.key === 'X1').views.some(v => v.made), 'no made-up view');
    const sides = [{}, {a: '#1', b: '#2'}, {a: A, b: B}];
    for (const s of sides) {
        await take(`/api/start?${q(s)}`);
    }
    for (const view of views) {
        for (const element of Object.keys(PAGE_ELEMENTS)) {
            const r = await take(`/api/element?${q({element, race: 'X1', view, a: '#1', b: '#2'})}`);
            if (element !== 'rider') {
                assert.equal(r.json.A.run?.id, 1, `${element} ${view}: ${JSON.stringify(r.json.A)}`);
                assert.equal(r.json.B.run?.id, 2, `${element} ${view}`);
            }
        }
        for (const filter of ['all', 'false']) {
            await take(`/api/pulls?${q({race: 'X1', view, a: '#1', b: '#2', filter})}`);
        }
        await take(`/api/pull?${q({race: 'X1', view, a: '#1', b: '#2', i: '1'})}`);
    }
    for (const element of Object.keys(PAGE_ELEMENTS)) {
        await take(`/api/element?${q({element, race: 'X1', a: A, b: B})}`);
    }
    await take('/api/ladder?race=X1');
    for (const p of ['/', '/e/pulls', '/e/ladder', ...Object.keys(PAGE_ELEMENTS).map(e => `/e/${e}`)]) {
        await take(p);
    }
    for (const [p, r] of answers) {
        noLeak(p, r);
    }
});

test('serve: as a script it prints its address; imported it starts nothing', async () => {
    const child = spawn(process.execPath, [SERVE, '--data', dataDir, '--port', '0'], {stdio: ['ignore', 'pipe', 'pipe']});
    try {
        const line = await new Promise((resolve, reject) => {
            let out = '';
            child.stdout.on('data', c => {
                out += c;
                if (out.includes('\n')) {
                    resolve(out.split('\n')[0]);
                }
            });
            child.on('exit', code => reject(new Error(`exited ${code}`)));
        });
        const m = line.match(/^analyser: http:\/\/127\.0\.0\.1:(\d+)\/$/);
        assert.ok(m, line);
        const other = Number(m[1]);
        assert.notEqual(other, port);
        const r = await new Promise((resolve, reject) => {
            http.get({host: '127.0.0.1', port: other, path: '/api/ladder?race=X1'}, res => {
                res.resume();
                res.on('end', () => resolve(res.statusCode));
            }).on('error', reject);
        });
        assert.equal(r, 200);
    } finally {
        child.kill();
    }
    // A bad --port is refused.
    const bad = spawn(process.execPath, [SERVE, '--port', 'x'], {stdio: ['ignore', 'pipe', 'pipe']});
    const code = await new Promise(resolve => bad.on('exit', resolve));
    assert.notEqual(code, 0);
    // Imported, it listens on nothing: the process ends by itself (a server would keep it running).
    const imp = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(SERVE)}); console.log('imported');`],
                      {stdio: ['ignore', 'pipe', 'pipe']});
    let said = '';
    imp.stdout.on('data', c => {
        said += c;
    });
    const timer = setTimeout(() => imp.kill(), 10000);
    const end = await new Promise(resolve => imp.on('exit', (c, sig) => resolve({c, sig})));
    clearTimeout(timer);
    assert.deepEqual(end, {c: 0, sig: null});
    assert.equal(said, 'imported\n');
});


test('serve: the answers name no path of the repository the engines are named in, on the 200 and the 400 path', async () => {
    // A repository without a branch next: resolving `next` names the repository's path in its message.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-serve-bare-'));
    made.push(bare);
    git(bare, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(bare, 'one.txt'), 'one\n');
    git(bare, 'add', '.');
    git(bare, 'commit', '-q', '-m', 'first');
    const other = await startServer({dataDir, repo: bare, port: 0});
    try {
        const at = p => request(p, {host: `127.0.0.1:${other.port}`, port: other.port});
        const start = await at(`/api/start?${q({a: '#1', b: 'next'})}`);
        assert.equal(start.status, 200);
        assert.match(start.json.B.error, /unknown engine "next".* in the checkout$/);
        const el = await at(`/api/element?${q({element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: 'next'})}`);
        assert.match(el.json.B.error, /in the checkout$/);
        for (const r of [start, el]) {
            for (const s of [bare, path.basename(bare), ROOT, dataDir]) {
                assert.ok(!r.text.includes(s), `answer holds ${s}`);
            }
        }
    } finally {
        await other.close();
    }
});


test('serve: a save whose re-score fails answers 200 with rescoreError, naming no path', async () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-serve-rescore-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    const {DatabaseSync} = await import('node:sqlite');
    const db = new DatabaseSync(path.join(copy, 'race-runs.sqlite'));
    db.exec('ALTER TABLE figures DROP COLUMN input_sha');
    db.close();
    const other = await startServer({dataDir: copy, repo, port: 0});
    try {
        const r = await request('/api/sections', {
            method: 'POST', host: `127.0.0.1:${other.port}`, port: other.port,
            body: JSON.stringify({race: 'X1', sections: [{kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'}]}),
            headers: {'Content-Type': 'application/json', 'X-Analyser-Token': other.token}});
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.rescored, null);
        assert.equal(r.json.rescoreError,
                     'race-runs.sqlite was made by an older run store (figures without input_sha): remove it and run again');
        for (const s of [copy, path.basename(copy), ROOT, repo]) {
            assert.ok(!r.text.includes(s), `answer holds ${s}`);
        }
    } finally {
        await other.close();
    }
});


test('serve: staticDir is no command-line flag', async () => {
    const child = spawn(process.execPath, [SERVE, '--data', dataDir, '--port', '0', '--static', pagesDir], {stdio: ['ignore', 'pipe', 'pipe']});
    let err = '';
    child.stderr.on('data', c => {
        err += c;
    });
    const code = await new Promise(resolve => child.on('exit', resolve));
    assert.equal(code, 1);
    assert.match(err, /unknown argument "--static"/);
});


// Last: the checked-in static folder is as it was before the tests.
test('serve: no test wrote into the checked-in static folder', () => {
    assert.deepEqual(listFiles(STATIC), STATIC_BEFORE);
});
