import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {resolveEngine, engineDir} from '../tools/analyser/engines.mjs';

// Every temp folder of the tests, removed at the end.
const made = [];
const tmp = prefix => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(dir);
    return dir;
};
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// A temp git repo with made-up files: two commits on `main`, the tag v9.9.9 on the first one.
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();

function makeRepo() {
    const dir = tmp('analyser-engines-');
    git(dir, 'init', '-q', '-b', 'main');
    fs.mkdirSync(`${dir}/pages/src/engine`, {recursive: true});
    fs.writeFileSync(`${dir}/pages/src/engine/one.mjs`, 'export const one = 1;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    git(dir, 'tag', 'v9.9.9');
    const first = git(dir, 'rev-parse', 'HEAD');
    fs.writeFileSync(`${dir}/pages/src/engine/two.mjs`, 'export const two = 2;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'second');
    git(dir, 'branch', 'side');
    return {dir, first, second: git(dir, 'rev-parse', 'HEAD')};
}

test('resolveEngine: a tag, a branch, a commit', () => {
    const {dir, first, second} = makeRepo();
    assert.deepEqual(resolveEngine('v9.9.9', {repo: dir}), {engine: 'v9.9.9', commit: first});
    assert.deepEqual(resolveEngine('main', {repo: dir}), {engine: second.slice(0, 12), commit: second});
    assert.deepEqual(resolveEngine('side', {repo: dir}), {engine: second.slice(0, 12), commit: second});
    assert.deepEqual(resolveEngine(first, {repo: dir}), {engine: first.slice(0, 12), commit: first});
    assert.deepEqual(resolveEngine(first.slice(0, 7), {repo: dir}), {engine: first.slice(0, 12), commit: first});
});

test('resolveEngine: a clean directory is its HEAD, a tag that is no engine name is a commit', () => {
    const {dir, second} = makeRepo();
    assert.deepEqual(resolveEngine(dir, {repo: '/nowhere'}), {engine: second.slice(0, 12), commit: second});
    git(dir, 'tag', 'odd_tag');
    assert.deepEqual(resolveEngine('odd_tag', {repo: dir}), {engine: second.slice(0, 12), commit: second});
});

test('resolveEngine: a dirty worktree is refused', () => {
    const {dir} = makeRepo();
    fs.writeFileSync(`${dir}/loose.txt`, 'not committed\n');
    assert.throws(() => resolveEngine(dir, {repo: dir}), /uncommitted/);
});

test('resolveEngine: unknown -> error naming it', () => {
    const {dir} = makeRepo();
    assert.throws(() => resolveEngine('no-such-thing', {repo: dir}), /no-such-thing/);
});

test('engineDir: extracts once', () => {
    const {dir, first} = makeRepo();
    const dataDir = tmp('analyser-data-');
    const spec = resolveEngine('v9.9.9', {repo: dir});
    const out = engineDir(spec, {dataDir, repo: dir});
    assert.equal(out, path.join(dataDir, 'engines', 'v9.9.9'));
    assert.equal(fs.readFileSync(`${out}/pages/src/engine/one.mjs`, 'utf8'), 'export const one = 1;\n');
    assert.ok(!fs.existsSync(`${out}/pages/src/engine/two.mjs`), 'the tag is the first commit only');
    assert.deepEqual(fs.readdirSync(`${dataDir}/engines`), ['v9.9.9'], 'no temp folder is left');
    fs.writeFileSync(`${out}/marker`, 'mine');
    assert.equal(engineDir(spec, {dataDir, repo: dir}), out);
    assert.equal(fs.readFileSync(`${out}/marker`, 'utf8'), 'mine', 'a second call does not extract again');
    assert.ok(first);
});

test('engineDir: a leftover .tmp folder of a crash is ignored, a commit engine extracts its own commit', () => {
    const {dir, second} = makeRepo();
    const dataDir = tmp('analyser-data-');
    const spec = resolveEngine('main', {repo: dir});
    fs.mkdirSync(`${dataDir}/engines/.tmp-${spec.engine}-1`, {recursive: true});
    fs.writeFileSync(`${dataDir}/engines/.tmp-${spec.engine}-1/stale`, 'x');
    const out = engineDir(spec, {dataDir, repo: dir});
    assert.equal(out, path.join(dataDir, 'engines', second.slice(0, 12)));
    assert.ok(fs.existsSync(`${out}/pages/src/engine/two.mjs`));
    assert.ok(!fs.existsSync(`${out}/stale`));
});
