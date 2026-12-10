// The element pages' entry (static/element.html, served for every /e/<element>): loads the page module
// /static/pages/<element>.js and starts the page with its lanes (lib/page.js startPage). A page module that cannot be
// loaded leaves the page with its controls and the sections lane, and says so.
import {startPage} from './page.js';

const element = (() => {
    try {
        return decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] ?? '');
    } catch {
        return '';
    }
})();

let mod = {};
let notice = null;
if (/^[A-Za-z0-9-]+$/.test(element)) {
    try {
        mod = await import(`/static/pages/${element}.js`);
    } catch (e) {
        notice = `The page module pages/${element}.js could not be loaded (${e?.message ?? e}): only the controls and the sections are drawn.`;
    }
} else {
    notice = 'No element named in the address (/e/<element>).';
}
await startPage({element, lanes: mod.lanes ?? (() => []), extraControls: mod.extraControls ?? null, runs: mod.runs ?? true,
                 sharedTerrain: mod.sharedTerrain ?? true, notice});
