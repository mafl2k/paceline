import test from 'node:test';
import assert from 'node:assert/strict';
import {shortName, shortFirstName, SHORT_NAME_MAX} from '../pages/src/engine/shortname.mjs';

// Made-up names only.
const CASES = [
    ['Tom Baker [XYZ]', 'Tom Baker'],
    ['Anna Lind (Team XYZ B-52s)', 'Anna Lind'],
    ['Ben Roe[XYZ]', 'Ben Roe'],
    ['Tom [XYZ] Berg', 'Tom Berg'],
    ['Ida Nord [XYZ]🐗', 'Ida Nord'],
    ['Mark Doe (Long Team/Other &#', 'Mark Doe'],
    ['Kai Moe (Long Team ㈅', 'Kai Moe'],
    ['Mara | TeamXY', 'Mara'],
    ['RiderX ➤ [XYZ]', 'RiderX'],
    ['(XYZ)', '(XYZ)'],
    ['D [RC] \u00AE\u{FE0F}', 'D [RC] \u00AE\u{FE0F}'],
    ['Al [RC]', 'Al'],
    ['Lena Hofstetter', 'Lena Hofstetter'],
    ['', ''],
];

test('shortName: the brief cases', () => {
    for (const [name, want] of CASES) {
        assert.equal(shortName(name), want, JSON.stringify(name));
    }
});

test('shortName: longer than SHORT_NAME_MAX is cut to 19 characters plus …', () => {
    assert.equal(SHORT_NAME_MAX, 20);
    const long = 'Bartholomew Quenneville';    // 23 characters with the space
    const name = 'Abcdefghijklmnopqrstuvwxy';    // 25 letters, no tags
    assert.equal(shortName(name), 'Abcdefghijklmnopqrs…');
    assert.equal([...shortName(name)].length, 20);
    assert.equal(shortName(long), 'Bartholomew Quennev…');
    // Exactly 20 stays whole.
    assert.equal(shortName('Abcdefghijklmnopqrst'), 'Abcdefghijklmnopqrst');
    // Code points, not UTF-16 units: a cut never splits a surrogate pair.
    assert.equal(shortName('𝓐'.repeat(25)), '𝓐'.repeat(19) + '…');
    // The cut is trimmed before the …
    assert.equal(shortName('Abcdefghijklmnopqr Stuvw'), 'Abcdefghijklmnopqr…');
});

test('shortName: entity fragments, pipes, symbols and fallbacks', () => {
    assert.equal(shortName('Lena Holt &amp'), 'Lena Holt');
    assert.equal(shortName('Lena Holt &#12'), 'Lena Holt');
    assert.equal(shortName('  Lena   Holt  '), 'Lena Holt');
    assert.equal(shortName('Lena (A [B] C) Holt'), 'Lena Holt');
    // One word before the pipe, the emoji goes too.
    assert.equal(shortName('🐺 | Lena'), 'Lena');
    assert.equal(shortName('Lena \u{1F43A}\u{200D}\u{1F9BA} Holt'), 'Lena Holt');
    // Emoji only: the original.
    assert.equal(shortName(' 🐺🐺 '), '🐺🐺');
    // Non-strings.
    assert.equal(shortName(null), '');
    assert.equal(shortName(undefined), '');
    assert.equal(shortName(42), '42');
});

test('shortFirstName: the first word with a letter of the short name', () => {
    assert.equal(shortFirstName('Tom Baker [XYZ]'), 'Tom');
    assert.equal(shortFirstName('[XYZ] Tom Baker'), 'Tom');
    assert.equal(shortFirstName('🐗 Ida Nord'), 'Ida');
    assert.equal(shortFirstName('77 Ida Nord'), 'Ida');
    assert.equal(shortFirstName('(XYZ)'), '(XYZ)');
    assert.equal(shortFirstName('D [RC] \u00AE\u{FE0F}'), 'D');
});


test('shortName: the pipe, split at the first one', () => {
    assert.equal(shortName('Mara | TeamXY'), 'Mara');    // one word after it: the part before
    assert.equal(shortName('Tom Baker | [XYZ]'), 'Tom Baker');    // nothing left after it: the part before
    assert.equal(shortName('Tom Baker |'), 'Tom Baker');
    assert.equal(shortName('XYZ | Tom Baker'), 'Tom Baker');    // one word before it: the part after
    assert.equal(shortName('Tom Baker | Team XYZ'), 'Tom Baker | Team XYZ');    // else both
    assert.equal(shortName('X | Y | Z'), 'Y | Z');
    assert.equal(shortName('Mara|TeamXY'), 'Mara');    // spaces around it optional
    assert.equal(shortFirstName('XYZ | Tom Baker'), 'Tom');
});

test('shortName: skin tones and flag tag characters go', () => {
    assert.equal(shortName('Tom Baker \u{1F3FD}'), 'Tom Baker');
    assert.equal(shortName('Tom Baker \u{1F44D}\u{1F3FD}'), 'Tom Baker');
    // 17 letters and the Scotland flag (black flag + tag characters + cancel tag): no cut, no leftovers.
    const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
    assert.equal(shortName(`Rosalind Pemberton ${scotland}`), 'Rosalind Pemberton');
});

test('shortName: the fallback original is capped too', () => {
    const name = '[ABCDEFGHIJ] [KLMNOPQRS] (TUV)';
    assert.equal([...name].length, 30);
    assert.equal(shortName(name), '[ABCDEFGHIJ] [KLMNO…');
});
