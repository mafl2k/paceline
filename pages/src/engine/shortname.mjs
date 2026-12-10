// Short rider names for the overlay windows (user, 10 Dec 2026: strip tags for display, shorten as a
// fallback). Zwift names carry team tags, emojis and cut-off junk; inside one team the tag says
// nothing, and the Info window fits its text to the longest name, so one long name makes every line
// small. Display only: plan data, matching, recordings, uploads and the settings window keep the full
// name. Pure logic (no DOM, no Sauce imports).

// Longer names are cut to SHORT_NAME_MAX - 1 characters plus '…' (code points), the fallback too.
export const SHORT_NAME_MAX = 20;

const LETTER = /\p{L}/u;
// Emoji and symbols, skin tones, the variation selector, the zero-width joiner and the tag characters of
// flag sequences (escaped: no invisible characters in the source).
const SYMBOLS = /[\p{Extended_Pictographic}\p{So}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{E0020}-\u{E007F}]/gu;
const CLOSED_TAG = /\[[^[\]]*\]|\([^()]*\)/g;


// The name as the windows show it: without closed [..] / (..) tags, a tag cut off by Zwift, a
// team part beside a pipe (pipePart), emoji and symbols, and an entity fragment cut at the end. When that
// leaves less than 2 characters or no letter, the original (trimmed). Longer than SHORT_NAME_MAX: cut with '…'.
export function shortName(name) {
    const orig = String(name ?? '').trim();
    let s = orig.replace(/&#?[a-z0-9]*$/i, '');
    // Closed tags anywhere; repeated so a nested one goes too ("(A [B] C)").
    for (let prev = null; prev !== s;) {
        prev = s;
        s = s.replace(CLOSED_TAG, ' ');
    }
    // An unclosed tag after a space: Zwift cut the name inside it.
    s = s.replace(/\s[([].*$/s, '');
    s = pipePart(s);
    s = s.replace(SYMBOLS, '').replace(/\s+/g, ' ').trim();
    // Nothing usable left: the original, capped as well (the windows never show more than SHORT_NAME_MAX).
    return cap([...s].length < 2 || !LETTER.test(s) ? orig : s);
}


// Longer than SHORT_NAME_MAX: the first SHORT_NAME_MAX - 1 characters, trimmed, and '…' (code points).
function cap(s) {
    const chars = [...s];
    return chars.length > SHORT_NAME_MAX ? chars.slice(0, SHORT_NAME_MAX - 1).join('').trim() + '…' : s;
}


// A name with a pipe, split at the first one: "Mara | TeamXY" (one word after it) keeps the part before,
// "XYZ | Tom Baker" (one word before it, a letter after it) keeps the part after; else both stay
// ("Tom Baker | Team XYZ"). Nothing after it (its tag removed: "Tom Baker | [XYZ]") keeps the part before.
// The kept part needs a letter.
function pipePart(s) {
    const m = /\s*\|\s*/.exec(s);
    if (!m) {
        return s;
    }
    const before = s.slice(0, m.index).trim();
    const after = s.slice(m.index + m[0].length).trim();
    const oneWord = x => x !== '' && !/\s/.test(x);
    if ((after === '' || oneWord(after)) && LETTER.test(before)) {
        return before;
    }
    if (oneWord(before) && LETTER.test(after)) {
        return after;
    }
    return s;
}


// The first word of the short name that has a letter (the gap warning, the wheel cue); the first word
// when none has one.
export function shortFirstName(name) {
    const words = shortName(name).split(/\s+/);
    return words.find(w => LETTER.test(w)) ?? words[0];
}
