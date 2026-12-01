// The analyser's engine store. An engine is named by a release tag (v0.3.7) or by 12 hex digits of a commit; it is
// extracted once, with `git archive`, into <dataDir>/engines/<engine> and run from there (tools/race-ref/engines.mjs
// runEngine takes such a folder). resolveEngine turns what the user typed into the name and the full commit;
// engineDir makes sure the folder exists. Git runs without a shell (execFileSync), so a spec is never parsed by one.

import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {isEngineName} from './identity.mjs';

const COMMIT_RE = /^[0-9a-f]{40}$/;
const ARCHIVE_MAX_BYTES = 1024 * 1024 * 1024;


function git(repo, ...args) {
    return execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}


function isDirectory(p) {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}


// The full sha a ref names in `repo` (as a commit), or null.
function commitOf(repo, ref) {
    try {
        const sha = git(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
        return COMMIT_RE.test(sha) ? sha : null;
    } catch {
        return null;
    }
}


// spec -> {engine, commit}. In this order: (1) an existing directory (a checkout or worktree): refused while it has
// uncommitted changes, else its HEAD; (2) an exact tag of `repo`: the tag is the engine (when it is a valid engine name,
// else the commit's 12 hex); (3) anything git can name as a commit (branch, sha, abbreviated sha): its first 12 hex.
// `commit` is always the full 40-hex sha.
export function resolveEngine(spec, {repo}) {
    if (typeof spec !== 'string' || spec === '' || spec.startsWith('-')) {
        throw new Error(`engine: unknown engine ${JSON.stringify(spec)}`);
    }
    if (isDirectory(spec)) {
        let dirty;
        let commit;
        try {
            dirty = git(spec, 'status', '--porcelain');
            commit = commitOf(spec, 'HEAD');
        } catch (e) {
            throw new Error(`engine: ${spec} is a folder but not a git checkout (${String(e.stderr || e.message).trim()})`);
        }
        if (dirty !== '') {
            throw new Error(`engine: ${spec} has uncommitted changes: commit them first`);
        }
        if (!commit) {
            throw new Error(`engine: ${spec} has no commit`);
        }
        return {engine: commit.slice(0, 12), commit};
    }
    const tags = (() => {
        try {
            return git(repo, 'tag', '-l', spec).split('\n');
        } catch {
            return [];
        }
    })();
    if (tags.includes(spec)) {
        const commit = commitOf(repo, `refs/tags/${spec}`);
        if (commit) {
            return {engine: isEngineName(spec) ? spec : commit.slice(0, 12), commit};
        }
    }
    const commit = commitOf(repo, spec);
    if (!commit) {
        throw new Error(`engine: unknown engine ${JSON.stringify(spec)}: neither a folder, a tag nor a commit in ${repo}`);
    }
    return {engine: commit.slice(0, 12), commit};
}


// The folder of an engine: <dataDir>/engines/<engine>, reused as it is when it exists. Else the commit's files are
// extracted (git archive | tar -x) into <dataDir>/engines/.tmp-<engine>-<pid> and that is renamed, so a crash leaves no
// half folder under the engine's name; a .tmp-* folder of an earlier run is never reused.
export function engineDir({engine, commit}, {dataDir, repo}) {
    if (!isEngineName(engine) || !COMMIT_RE.test(commit ?? '')) {
        throw new Error(`engine: bad engine ${JSON.stringify(engine)} / commit ${JSON.stringify(commit)}`);
    }
    const root = path.join(dataDir, 'engines');
    const dir = path.join(root, engine);
    if (fs.existsSync(dir)) {
        return dir;
    }
    fs.mkdirSync(root, {recursive: true});
    const tmp = path.join(root, `.tmp-${engine}-${process.pid}`);
    fs.rmSync(tmp, {recursive: true, force: true});
    fs.mkdirSync(tmp);
    try {
        let archive;
        try {
            archive = execFileSync('git', ['-C', repo, 'archive', '--format=tar', commit], {maxBuffer: ARCHIVE_MAX_BYTES, stdio: ['ignore', 'pipe', 'pipe']});
        } catch (e) {
            throw new Error(`engine: git archive of ${commit} in ${repo} failed: ${String(e.stderr || e.message).trim()}`);
        }
        const tar = spawnSync('tar', ['-x', '-C', tmp], {input: archive, maxBuffer: ARCHIVE_MAX_BYTES});
        if (tar.status !== 0) {
            throw new Error(`engine: tar failed for ${commit}: ${String(tar.stderr || tar.error?.message || tar.status).trim()}`);
        }
        try {
            fs.renameSync(tmp, dir);
        } catch (e) {
            // Another process made the folder first: use its.
            if (!fs.existsSync(dir)) {
                throw e;
            }
        }
    } finally {
        fs.rmSync(tmp, {recursive: true, force: true});
    }
    return dir;
}
