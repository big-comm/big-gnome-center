// SPDX-License-Identifier: GPL-3.0-or-later
// Big Launcher pure modules: matching and highlights, wallpaper palette, trail.
import assert from 'node:assert/strict';

const root = new URL('../usr/share/gnome-shell/extensions/big-launcher@communitybig.org/', import.meta.url);
const Matcher = await import(new URL('matcher.js', root));
const Palette = await import(new URL('palette.js', root));
const Trail = await import(new URL('trailMath.js', root));
const Calc = await import(new URL('calc.js', root));
const Labels = await import(new URL('labels.js', root));

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

// ---- matching -----------------------------------------------------------------

const lit = (q, name) => Matcher.positions(q, name).map(i => name[i]).join('');

scenario('highlights follow the kind of match', () => {
    assert.deepEqual(Matcher.positions('ter', 'Terminal'), [0, 1, 2]);
    assert.equal(lit('tex', 'Editor de Texto'), 'Tex');
    assert.deepEqual(Matcher.positions('tex', 'Editor de Texto'), [10, 11, 12]);
    // initials
    assert.deepEqual(Matcher.positions('edt', 'Editor de Texto'), [0, 7, 10]);
    // substring
    assert.deepEqual(Matcher.positions('fox', 'Firefox'), [4, 5, 6]);
    // loose letters
    assert.equal(lit('frfx', 'Firefox'), 'Frfx');
});

scenario('accents and capitals do not move the highlight', () => {
    assert.equal(lit('config', 'Configurações'), 'Config');
    assert.equal(lit('acoes', 'Configurações'), 'ações');
    assert.equal(lit('CALC', 'Calculadora'), 'Calc');
});

scenario('nothing to highlight when only the keywords matched', () => {
    assert.deepEqual(Matcher.positions('browser', 'Firefox'), []);
    assert.deepEqual(Matcher.positions('', 'Firefox'), []);
});

scenario('every highlighted index is inside the name and in order', () => {
    const names = ['Big Video Converter', 'Terminal — ~/Projetos/big-gnome-center', 'LibreOffice Writer', 'Ação rápida'];
    for (const name of names) {
        for (let len = 1; len <= 4; len++) {
            for (let start = 0; start + len <= name.length; start += 3) {
                const q = name.slice(start, start + len);
                const pos = Matcher.positions(q, name);
                assert.ok(pos.every((p, i) => p >= 0 && p < name.length && (i === 0 || p > pos[i - 1])), `${q} in ${name}`);
            }
        }
    }
});

scenario('ranking still puts the prefix first', () => {
    const items = [{name: 'Big Video Converter'}, {name: 'Terminal'}, {name: 'Editor de Texto'}];
    // "Conver-te-r" matches too, but only as a substring, so it comes last.
    assert.deepEqual(Matcher.rank('te', items, i => i, 10).map(i => i.name),
        ['Terminal', 'Editor de Texto', 'Big Video Converter']);
});

// ---- palette ----------------------------------------------------------------

/** An RGBA image made of horizontal bands: [[r, g, b, share], ...] */
function image(bands, width = 40, height = 20) {
    const data = new Uint8Array(width * height * 4);
    let y = 0;
    for (const [r, g, b, share] of bands) {
        const rows = Math.round(height * share);
        for (let k = 0; k < rows && y < height; k++, y++) {
            for (let x = 0; x < width; x++)
                data.set([r, g, b, 255], (y * width + x) * 4);
        }
    }
    return [data, width, height, width * 4, 4];
}
const hue = hex => {
    const [r, g, b] = Palette.parseHex(hex).map(c => c / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (!d)
        return 0;
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return h * 60;
};
const lightness = hex => {
    const c = Palette.parseHex(hex);
    return (Math.max(...c) + Math.min(...c)) / 510;
};
const near = (a, b, tol) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= tol;

scenario('a teal wallpaper with an orange flower: teal accent, orange matches', () => {
    // The green is closer to teal and covers more, but the orange stands out more.
    const p = Palette.paletteFromPixels(...image([[70, 160, 150, 0.65], [110, 170, 60, 0.2],
        [230, 120, 40, 0.05], [20, 30, 30, 0.1]]));
    assert.ok(near(hue(p.accent), 172, 15), `accent ${p.accent}`);
    assert.ok(near(hue(p.match), 26, 20), `match ${p.match}`);
});

scenario('the palette is dark with light text, whatever the wallpaper', () => {
    const walls = [
        [[255, 255, 255, 1]],
        [[0, 0, 0, 1]],
        [[240, 80, 160, 0.5], [40, 20, 80, 0.5]],
        [[120, 120, 120, 1]],
    ];
    for (const bands of walls) {
        const p = Palette.paletteFromPixels(...image(bands));
        for (const key of ['ground', 'surface', 'line', 'accent', 'match', 'text', 'muted'])
            assert.match(p[key], /^#[0-9a-f]{6}$/, key);
        assert.ok(lightness(p.ground) < 0.12, `ground ${p.ground}`);
        assert.ok(lightness(p.text) > 0.88, `text ${p.text}`);
        assert.ok(lightness(p.accent) > 0.6, `accent ${p.accent}`);
    }
});

scenario('RGB rows with padding are read correctly', () => {
    const width = 5, height = 4, stride = 16; // 15 bytes of pixels + 1 of padding
    const data = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++)
            data.set([200, 40, 60], y * stride + x * 3);
        data[y * stride + 15] = 255; // padding must be ignored
    }
    const p = Palette.paletteFromPixels(data, width, height, stride, 3);
    assert.ok(near(hue(p.accent), 350, 15), `accent ${p.accent}`);
});

scenario('nothing to read gives no palette', () => {
    assert.equal(Palette.paletteFromPixels(new Uint8Array(0), 0, 0, 0, 4), null);
    assert.equal(Palette.paletteFromPixels(null, 4, 4, 16, 4), null);
});

scenario('a palette around one accent keeps its hue', () => {
    const p = Palette.paletteFromAccent('#A884FF');
    assert.ok(near(hue(p.accent), hue('#A884FF'), 6));
    assert.ok(lightness(p.ground) < 0.12);
    assert.ok(!near(hue(p.match), hue(p.accent), 60));
    assert.equal(Palette.paletteFromAccent('nonsense').accent, Palette.paletteFromAccent('#A884FF').accent);
});

scenario('rgba() for St styles', () => {
    assert.equal(Palette.rgba('#e9a7ab', 0.5), 'rgba(233, 167, 171, 0.5)');
    assert.equal(Palette.rgba('#abc', 1), 'rgba(170, 187, 204, 1)');
    assert.equal(Palette.rgba('not a color', 0.25), 'rgba(168, 132, 255, 0.25)');
});

// ---- trail ------------------------------------------------------------------

const row0 = {x: 0, y: 0, w: 100, h: 30};
const row3 = {x: 0, y: 90, w: 100, h: 30};

scenario('the trail starts as one smear and ends on the new place', () => {
    const start = Trail.trailShape(row0, row3, 0);
    assert.deepEqual(start.tail, row0);
    assert.equal(start.fade, 1);
    const ys = start.polygon.map(p => p[1]);
    assert.equal(Math.min(...ys), 0);
    assert.equal(Math.max(...ys), 120);
    const end = Trail.trailShape(row0, row3, 1);
    assert.deepEqual(end.tail, row3);
    assert.equal(end.fade, 0);
});

scenario('the tail moves fast first (ease-out), then fades', () => {
    const half = Trail.trailShape(row0, row3, 0.5);
    assert.ok(half.tail.y > 45, `tail ${half.tail.y}`); // past the middle at half time
    assert.ok(half.fade > 0 && half.fade < 1);
});

scenario('clocks running behind never stretch the trail', () => {
    // A negative progress once extrapolated the tail far beyond the rows.
    const early = Trail.trailShape(row0, row3, -0.4);
    assert.deepEqual(early.tail, row0);
    const late = Trail.trailShape(row0, row3, 3);
    assert.deepEqual(late.tail, row3);
});

scenario('the hull wraps both boxes', () => {
    const cursorA = {x: 10, y: 5, w: 8, h: 17};
    const cursorB = {x: 26, y: 5, w: 8, h: 17};
    const poly = Trail.trailShape(cursorA, cursorB, 0).polygon;
    const xs = poly.map(p => p[0]);
    assert.equal(Math.min(...xs), 10);
    assert.equal(Math.max(...xs), 34);
    assert.equal(poly.length, 4);
});

// ---- calculator -------------------------------------------------------------

scenario('the calculator follows the usual precedence and both decimal marks', () => {
    assert.equal(Calc.evaluate('2+3*4'), 14);
    assert.equal(Calc.evaluate('2^3^2'), 512, 'power is right-associative');
    assert.equal(Calc.evaluate('-(2^3)%5'), -3);
    assert.equal(Calc.evaluate('-2^2'), -4, 'a sign binds looser than ^');
    assert.equal(Calc.evaluate('2^-1'), 0.5);
    assert.equal(Calc.evaluate('3*-2'), -6);
    assert.equal(Calc.evaluate('1,5+1'), 2.5);
    assert.equal(Calc.evaluate('1.5+1'), 2.5);
    assert.equal(Calc.evaluate('1.234,5*2'), 2469);
    assert.equal(Calc.evaluate('6 × 7 ÷ 2'), 21);
});

scenario('anything that is not plain arithmetic gives no result', () => {
    for (const text of ['', '42', 'abc', '1+', '(1+2', '1,2,3+0', '1,,2+0', '.+1', '1/0', '0/0',
        '2+alert(1)', 'Math.PI*2', '1e5+1', '((((((((((1))))))))))+' + '1'.repeat(200)])
        assert.equal(Calc.evaluate(text), null, text);
});

scenario('a long or deeply nested input is bounded, not a crash', () => {
    const deep = `${'('.repeat(58)}1${')'.repeat(58)}+1`; // 119 characters
    assert.equal(Calc.evaluate(deep), 2);
    assert.equal(Calc.evaluate(`${'('.repeat(70)}1${')'.repeat(70)}+1`), null, 'over 120 characters');
    assert.equal(Calc.evaluate('9^9^9'), null, 'Infinity is not a result');
});

scenario('a result reads back as the same number, in the user\'s locale', () => {
    for (const locale of ['pt-BR', 'en-US', 'de-DE', 'xx-invalid']) {
        for (const value of [1234.5, 2468, 0.1 + 0.2, -1 / 3, 1e300, 2 ** 1000, 1e-12]) {
            const text = Calc.format(value, locale);
            assert.ok(!/∞|NaN/.test(text), `${locale}: ${text}`);
            if (!/e/.test(text)) {
                const back = Calc.evaluate(`${text}+0`);
                assert.ok(Math.abs(back - Math.round(value * 1e10) / 1e10) < 1e-9, `${locale}: ${text} -> ${back}`);
            }
        }
    }
    assert.equal(Calc.format(1234.5, 'pt-BR'), '1234,5');
    assert.equal(Calc.format(1234.5, 'en-US'), '1234.5');
    assert.equal(Calc.format(0.1 + 0.2, 'en-US'), '0.3');
    assert.equal(Calc.format(1e300, 'pt-BR'), '1e300');
    assert.equal(Calc.format(1.25e20, 'pt-BR'), '1,25e20', 'trailing zeros of the mantissa go');
    assert.equal(Calc.format(-2.5e-12, 'en-US'), '-2.5e-12');
});

// ---- labels ---------------------------------------------------------------

scenario('shortcut labels read like the Center shows them', () => {
    assert.equal(Labels.accelLabel('<Super><Shift>b'), 'Super+Shift+B');
    assert.equal(Labels.accelLabel('<Shift><Super>Return'), 'Super+Shift+Enter');
    assert.equal(Labels.accelLabel('<Primary><Alt>space'), 'Ctrl+Alt+Space');
    assert.deepEqual(Labels.parseAccel('<Super>space'), {mods: ['super'], key: 'space'});
    assert.deepEqual(Labels.parseAccel('<Control><Primary><Shift>a'), {mods: ['ctrl', 'shift'], key: 'a'});
    assert.equal(Labels.parseAccel('<Super>'), null);
    assert.deepEqual(Labels.parseAccel('space'), {mods: [], key: 'space'});
    assert.deepEqual(Labels.parseAccel('<Super'), {mods: [], key: '<Super'}, 'an unclosed tag is not a modifier');
    assert.equal(Labels.accelLabel('<Super><Super>q'), 'Super+Q');
});

scenario('names are escaped and an emoji does not move the highlight', () => {
    const name = '😀 Terminal';
    const pos = Matcher.positions('ter', name);
    const markup = Labels.highlightMarkup(name, pos, '#ff0000');
    const lit = [...markup.matchAll(/weight="bold">([^<]*)</g)].map(m => m[1]).join('');
    assert.equal(lit, 'Ter');
    assert.ok(markup.startsWith('😀 '), 'the emoji stays whole');
    assert.ok(Labels.highlightMarkup('😀x', [0], '#f00').includes('bold">😀</span>'),
        'a highlighted emoji is not cut in half');
    const evil = Labels.highlightMarkup('<b>a & "b"</b>', [0], '"red');
    assert.ok(!/<b>|"red/.test(evil), evil);
    assert.ok(evil.includes('&lt;b&gt;a &amp; &quot;b&quot;&lt;/b&gt;') ||
        evil.includes('&lt;') && evil.includes('&amp;'));
});

scenario('GNOME shortcuts come back in the order they had', () => {
    const order = ['<Super>Down', '<Alt>F5'];
    const saved = {taken: ['<Super>Down'], order};
    assert.deepEqual(Labels.giveBack(['<Alt>F5'], saved), order);
    assert.deepEqual(Labels.giveBack([], {taken: order, order}), order);
    // Changed meanwhile: that choice stays first.
    assert.deepEqual(Labels.giveBack(['<Super>m'], saved), ['<Super>m', '<Super>Down']);
    assert.deepEqual(Labels.giveBack(order, saved), order, 'nothing twice');
    // Without the order, or not what was stored.
    assert.deepEqual(Labels.giveBack(['<Alt>F5'], ['<Super>Down']), ['<Alt>F5', '<Super>Down']);
    for (const bad of [null, 'x', 7, {}, {taken: 'x', order: 3}, {taken: [1], order: [null]}])
        assert.deepEqual(Labels.giveBack(['<Alt>F5'], bad), ['<Alt>F5']);
});

let failed = 0;
for (const [name, fn] of scenarios) {
    try {
        fn();
    } catch (e) {
        failed++;
        console.error(`FAIL ${name}\n  ${e.stack.split('\n').slice(0, 3).join('\n  ')}`);
    }
}
if (failed) {
    console.error(`${failed} of ${scenarios.length} Big Launcher scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Launcher scenarios passed`);
