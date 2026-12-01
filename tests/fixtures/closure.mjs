// The modules a module imports, directly or through others (relative static, bare and dynamic imports, re-exports):
// a Set of file URLs (hrefs), the module itself included. Shared by the tests that pin who may import what
// (gapcore.test.mjs, turns.test.mjs).
import {readFileSync} from 'node:fs';

export function importClosure(url, seen = new Set()) {
    if (seen.has(url.href)) {
        return seen;
    }
    seen.add(url.href);
    const src = readFileSync(url, 'utf8');
    const specs = [...src.matchAll(/(?:import|export)\s[^;]*?from\s+'([^']+)'/gs), ...src.matchAll(/import\s*\(?\s*'([^']+)'/g)];
    for (const [, spec] of specs) {
        if (spec.startsWith('.')) {
            importClosure(new URL(spec, url), seen);
        }
    }
    return seen;
}
