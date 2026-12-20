// SPDX-License-Identifier: GPL-3.0-or-later
// Layout math of Big Tiling (layout.js is pure, so Node loads it directly).
//
// `node big_tiling_layout.mjs` runs the scenarios.
// `node big_tiling_layout.mjs --dump` reads cases as JSON on stdin and prints
// computeRects() and neighbor() for each one, so Python can compare the
// Center preview.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const root = process.env.BGC_TILING_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_TILING_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/big-tiling@communitybig.org/', import.meta.url);
const L = await import(new URL('layout.js', root));

if (process.argv.includes('--dump')) {
    const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
    const out = cases.map(c => {
        const rects = L.computeRects(c.n, c.area,
            {ratio: c.ratio, weights: c.weights, gapIn: c.gapIn, gapOut: c.gapOut, maxStack: c.maxStack});
        const neighbors = rects.map((_r, i) =>
            Object.fromEntries(['left', 'right', 'up', 'down'].map(d => [d, L.neighbor(rects, i, d)])));
        return {rects, neighbors};
    });
    // Let the pipe drain: process.exit() would cut the output at 64 KiB.
    process.stdout.write(JSON.stringify(out), () => process.exit(0));
    await new Promise(() => {});
}

const AREA = {x: 0, y: 32, width: 1920, height: 1048};
const OPTS = {ratio: 0.55, weights: [], gapIn: 10, gapOut: 10, maxStack: 3};
const right = r => r.x + r.width;
const bottom = r => r.y + r.height;

// Every rect inside the area, integer, and at least `gap` away from the others.
function assertTiles(rects, area, gap, label) {
    const inner = L.innerArea(area, OPTS.gapOut);
    rects.forEach((a, i) => {
        for (const k of ['x', 'y', 'width', 'height'])
            assert.ok(Number.isInteger(a[k]), `${label}: rect ${i}.${k} = ${a[k]} is not an integer`);
        assert.ok(a.width > 0 && a.height > 0, `${label}: rect ${i} is empty`);
        assert.ok(a.x >= inner.x && a.y >= inner.y && right(a) <= right(inner) && bottom(a) <= bottom(inner),
            `${label}: rect ${i} ${JSON.stringify(a)} leaves ${JSON.stringify(inner)}`);
        rects.forEach((b, j) => {
            if (j <= i)
                return;
            const apart = b.x >= right(a) + gap || a.x >= right(b) + gap ||
                b.y >= bottom(a) + gap || a.y >= bottom(b) + gap;
            assert.ok(apart, `${label}: rects ${i} and ${j} overlap or touch: ${JSON.stringify([a, b])}`);
        });
    });
    // The tiles reach every edge of the inner area: no space is wasted.
    assert.equal(Math.min(...rects.map(r => r.x)), inner.x, `${label}: left edge`);
    assert.equal(Math.min(...rects.map(r => r.y)), inner.y, `${label}: top edge`);
    assert.equal(Math.max(...rects.map(right)), right(inner), `${label}: right edge`);
    assert.equal(Math.max(...rects.map(bottom)), bottom(inner), `${label}: bottom edge`);
}

// Deterministic pseudo-random numbers (mulberry32), so failures repeat.
function rng(seed) {
    return () => {
        seed |= 0;
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

scenario('normalizeWeights resets, normalizes and handles empty input', () => {
    assert.deepEqual(L.normalizeWeights([], 0), []);
    assert.deepEqual(L.normalizeWeights([0.5, 0.5], 4), [0.25, 0.25, 0.25, 0.25]);
    assert.deepEqual(L.normalizeWeights([2, 2], 2), [0.5, 0.5]);
    assert.deepEqual(L.normalizeWeights([0, 0], 2), [0.5, 0.5]);
    assert.deepEqual(L.normalizeWeights(null, 2), [0.5, 0.5]);
});

scenario('innerArea removes the outer gap and never goes below 1 px', () => {
    assert.deepEqual(L.innerArea(AREA, 10), {x: 10, y: 42, width: 1900, height: 1028});
    assert.deepEqual(L.innerArea({x: 0, y: 0, width: 10, height: 10}, 64), {x: 64, y: 64, width: 1, height: 1});
});

scenario('no window gives no rect; one window fills the inner area', () => {
    assert.deepEqual(L.computeRects(0, AREA, OPTS), []);
    assert.deepEqual(L.computeRects(1, AREA, OPTS), [L.innerArea(AREA, 10)]);
});

scenario('two windows: main on the left at the ratio, the other on the right', () => {
    const [main, side] = L.computeRects(2, AREA, OPTS);
    assert.equal(main.x, 10);
    assert.equal(main.width, Math.round((1900 - 10) * 0.55));
    assert.equal(side.x, right(main) + 10);
    assert.equal(main.height, 1028);
    assert.equal(side.height, 1028);
    assertTiles([main, side], AREA, 10, 'two');
});

scenario('the side column splits evenly and keeps the inner gap', () => {
    const rects = L.computeRects(4, AREA, OPTS);
    assert.equal(rects.length, 4);
    const stack = rects.slice(1);
    for (const r of stack)
        assert.equal(r.x, stack[0].x);
    assert.ok(Math.max(...stack.map(r => r.height)) - Math.min(...stack.map(r => r.height)) <= 1);
    assert.equal(stack[1].y, bottom(stack[0]) + 10);
    assertTiles(rects, AREA, 10, 'four');
});

scenario('the ratio is clamped to 0.2-0.8', () => {
    const wide = L.computeRects(2, AREA, {...OPTS, ratio: 0.99})[0];
    const narrow = L.computeRects(2, AREA, {...OPTS, ratio: 0.01})[0];
    assert.equal(wide.width, Math.round(1890 * L.RATIO_MAX));
    assert.equal(narrow.width, Math.round(1890 * L.RATIO_MIN));
});

scenario('the grid starts when the side column would pass max-stack', () => {
    assert.equal(L.isGrid(4, 3), false);
    assert.equal(L.isGrid(5, 3), true);
    assert.equal(L.isGrid(3, 1), true);
    assert.equal(L.isGrid(2, 0), false, 'max-stack below 1 still allows one side window');
});

scenario('grid shapes are near-square and follow the orientation', () => {
    assert.deepEqual(L.gridShape(4, true), [2, 2]);
    assert.deepEqual(L.gridShape(5, true), [3, 2]);
    assert.deepEqual(L.gridShape(7, true), [3, 3, 1]);
    assert.deepEqual(L.gridShape(6, false), [2, 2, 2]);
    assert.deepEqual(L.gridCell([3, 2], 0), [0, 0]);
    assert.deepEqual(L.gridCell([3, 2], 4), [1, 1]);
});

scenario('a short last grid row stretches to the full width', () => {
    const rects = L.computeRects(7, AREA, OPTS);
    const last = rects[6];
    assert.equal(last.x, 10);
    assert.equal(last.width, 1900);
    assertTiles(rects, AREA, 10, 'seven');
});

scenario('fitSizes gives a known minimum from the parts with room', () => {
    assert.deepEqual(L.fitSizes(1000, [0.5, 0.5]), [500, 500]);
    const [a, b] = L.fitSizes(1000, [0.5, 0.5], [700, 0]);
    assert.equal(a, 700);
    assert.equal(b, 300);
    const shared = L.fitSizes(1000, [0.5, 0.5], [800, 800]);
    assert.equal(shared[0] + shared[1], 1000, 'an impossible minimum keeps the total');
});

scenario('the main window gets its minimum width', () => {
    const [main] = L.computeRects(3, AREA, {...OPTS, mins: [{width: 1300, height: 0}, null, null]});
    assert.ok(main.width >= 1300, `main width ${main.width}`);
});

scenario('a stack window gets its minimum height', () => {
    const rects = L.computeRects(4, AREA, {...OPTS, mins: [null, null, {width: 0, height: 600}, null]});
    assert.ok(rects[2].height >= 600, `height ${rects[2].height}`);
    assertTiles(rects, AREA, 10, 'stack-min');
});

scenario('a column that cannot hold the minimum heights becomes a grid', () => {
    // Welcome, Text Editor, Files (min 380 px tall), Calculator (min 616).
    const area = {x: 57, y: 29, width: 1863, height: 1051};
    const mins = [null, null, {width: 0, height: 380}, {width: 0, height: 616}];
    const opts = {...OPTS, mins};
    const inner = L.innerArea(area, 10);
    assert.ok(L.stackOverflow(4, inner, 10, opts) > 0, 'the column cannot hold them');
    assert.equal(L.useGrid(4, inner, 10, opts), true);
    const rects = L.computeRects(4, area, opts);
    assertTiles(rects, area, 10, 'vm-grid');
    rects.forEach((r, i) => assert.ok(r.height >= Math.max(200, mins[i]?.height ?? 0), `window ${i} is ${r.height} px tall`));
    // Same, once the Text Editor refused to shrink below 200 px.
    const learned = [null, {width: 0, height: 200}, mins[2], mins[3]];
    assert.equal(L.useGrid(4, inner, 10, {...OPTS, mins: learned}), true);
    assertTiles(L.computeRects(4, area, {...OPTS, mins: learned}), area, 10, 'vm-grid-learned');
});

scenario('minimum sizes that fit keep the main window and column', () => {
    const mins = [{width: 900, height: 500}, null, {width: 0, height: 300}, null];
    const inner = L.innerArea(AREA, 10);
    assert.equal(L.stackOverflow(4, inner, 10, {...OPTS, mins}), 0);
    assert.equal(L.useGrid(4, inner, 10, {...OPTS, mins}), false);
    assert.equal(L.useGrid(2, inner, 10, {...OPTS, mins: [{width: 5000, height: 0}, null]}), false,
        'two windows never become a grid');
});

scenario('resize follows the grid chosen for minimum sizes', () => {
    const res = L.resize({ratio: 0.55, weights: [], shape: [2, 2]}, 4, 0, 'down', 0.05, 3);
    assert.equal(res.changed, true);
    assert.ok(res.grid.rows[0] > res.grid.rows[1], 'a row edge moved, not the column');
    assert.equal(res.ratio, 0.55);
});

scenario('chooseShape picks the grid that fits tall windows', () => {
    const inner = L.innerArea(AREA, 10);
    assert.deepEqual(L.chooseShape(5, inner, 10, []), [3, 2], 'no minimums keep the near-square grid');
    const tall = new Array(5).fill({width: 300, height: 700});
    const shape = L.chooseShape(5, inner, 10, tall);
    assert.equal(shape.length, 1, `5 windows 700 px tall fit only in one row, got ${shape}`);
});

scenario('neighbor finds the window in each direction', () => {
    const rects = L.computeRects(4, AREA, OPTS);
    assert.equal(L.neighbor(rects, 0, 'right'), 2, 'main -> middle of the column');
    assert.equal(L.neighbor(rects, 1, 'left'), 0);
    assert.equal(L.neighbor(rects, 3, 'left'), 0);
    assert.equal(L.neighbor(rects, 1, 'down'), 2);
    assert.equal(L.neighbor(rects, 2, 'up'), 1);
    assert.equal(L.neighbor(rects, 1, 'up'), -1);
    assert.equal(L.neighbor(rects, 0, 'left'), -1);
    assert.equal(L.neighbor(rects, 9, 'left'), -1);
});

scenario('neighbor prefers a window in line over a nearer one off to the side', () => {
    const rects = [
        {x: 0, y: 0, width: 100, height: 100},
        {x: 110, y: 300, width: 100, height: 100},
        {x: 500, y: 0, width: 100, height: 100},
    ];
    assert.equal(L.neighbor(rects, 0, 'right'), 2);
});

scenario('neighbor moves between grid rows', () => {
    const rects = L.computeRects(5, AREA, OPTS);
    assert.equal(L.neighbor(rects, 0, 'down'), 3);
    assert.equal(L.neighbor(rects, 4, 'up'), 2, 'right cell of row 2 -> right cell of row 1');
    assert.equal(L.neighbor(rects, 0, 'right'), 1);
});

scenario('resize left/right moves the main edge and stops at the limits', () => {
    const grow = L.resize({ratio: 0.55, weights: []}, 3, 0, 'right', 0.05);
    assert.equal(grow.changed, true);
    assert.ok(Math.abs(grow.ratio - 0.6) < 1e-9);
    const stop = L.resize({ratio: L.RATIO_MAX, weights: []}, 3, 1, 'right', 0.05);
    assert.equal(stop.changed, false);
    assert.equal(L.resize({ratio: 0.55, weights: []}, 1, 0, 'right').changed, false, 'one window');
});

scenario('resize up/down moves the edge nearest to the arrow in the column', () => {
    const state = {ratio: 0.55, weights: []};
    assert.equal(L.resize(state, 4, 0, 'down').changed, false, 'the main window has no row edge');
    assert.equal(L.resize(state, 2, 1, 'down').changed, false, 'a single side window has no row edge');
    const down = L.resize(state, 4, 1, 'down', 0.05);
    assert.ok(down.weights[0] > down.weights[1], 'first row grows');
    const up = L.resize(state, 4, 3, 'up', 0.05);
    assert.ok(up.weights[2] > up.weights[1], 'last row grows upward');
    assert.ok(Math.abs(down.weights.reduce((a, b) => a + b) - 1) < 1e-9);
    assert.deepEqual(state, {ratio: 0.55, weights: []}, 'the state is not mutated');
});

scenario('resize refuses to make a row smaller than the minimum weight', () => {
    let state = {ratio: 0.55, weights: []};
    let steps = 0;
    for (;;) {
        const res = L.resize(state, 3, 1, 'down', 0.05);
        if (!res.changed)
            break;
        state = res;
        steps++;
        assert.ok(steps < 50, 'resize never stops');
    }
    assert.ok(Math.min(...state.weights) >= L.WEIGHT_MIN - 1e-9);
});

scenario('resize in a grid moves a cell edge or a row edge', () => {
    const shape = [3, 2];
    const h = L.resize({ratio: 0.55, weights: [], shape}, 5, 1, 'right', 0.05);
    assert.equal(h.changed, true);
    assert.ok(h.grid.cols[0][1] > h.grid.cols[0][2]);
    assert.deepEqual(h.grid.cols[1], [0.5, 0.5], 'other rows keep their cells');
    const v = L.resize({ratio: 0.55, weights: [], shape}, 5, 4, 'up', 0.05);
    assert.ok(v.grid.rows[1] > v.grid.rows[0]);
    const rects = L.computeRects(5, AREA, {...OPTS, grid: {...h.grid, shape}});
    assert.ok(rects[1].width > rects[2].width);
    assertTiles(rects, AREA, 10, 'grid-resized');
});

scenario('grid resize stops at the minimum weight for cells and rows', () => {
    for (const [index, dir] of [[0, 'right'], [0, 'down']]) {
        let state = {ratio: 0.55, weights: [], shape: [3, 2]};
        let steps = 0;
        for (;;) {
            const res = L.resize(state, 5, index, dir, 0.05);
            if (!res.changed)
                break;
            state = {...state, grid: res.grid};
            assert.ok(++steps < 50, `grid ${dir} never stops`);
        }
        const all = [...state.grid.rows, ...state.grid.cols.flat()];
        assert.ok(steps > 0, `grid ${dir} never moved`);
        assert.ok(Math.min(...all) >= L.WEIGHT_MIN - 1e-9, `grid ${dir}: ${all}`);
    }
});

scenario('growWeight takes from the others in proportion and respects the minimum', () => {
    const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
    assert.ok(near(L.growWeight([0.5, 0.25, 0.25], 0, 0.1), [0.6, 0.2, 0.2]));
    assert.ok(near(L.growWeight([0.5, 0.25, 0.25], 0, -0.1), [0.4, 0.3, 0.3]));
    const capped = L.growWeight([0.7, 0.15, 0.15], 0, 0.1);
    assert.equal(capped, null, 'the others are already at the minimum');
    const partial = L.growWeight([0.6, 0.2, 0.2], 0, 0.2);
    assert.ok(Math.abs(partial[0] - 0.7) < 1e-9 && Math.min(...partial) >= L.WEIGHT_MIN - 1e-9);
    assert.equal(L.growWeight([0.15, 0.85], 0, -0.05), null, 'cannot go below the minimum');
    assert.equal(L.growWeight([1], 0, 0.1), null);
    for (const w of [L.growWeight([0.3, 0.3, 0.4], 2, 0.05), L.growWeight([0.3, 0.3, 0.4], 1, -0.05)])
        assert.ok(Math.abs(w.reduce((a, b) => a + b) - 1) < 1e-9, 'weights still sum to 1');
});

scenario('grow width: the main window pushes the column; a side window widens it', () => {
    const state = {ratio: 0.55, weights: []};
    const main = L.grow(state, 3, 0, 'width', 0.05);
    assert.ok(main.changed && Math.abs(main.ratio - 0.6) < 1e-9);
    const side = L.grow(state, 3, 2, 'width', 0.05);
    assert.ok(side.changed && Math.abs(side.ratio - 0.5) < 1e-9);
    const shrink = L.grow(state, 3, 0, 'width', -0.05);
    assert.ok(Math.abs(shrink.ratio - 0.5) < 1e-9);
    assert.equal(L.grow({ratio: L.RATIO_MAX, weights: []}, 2, 0, 'width', 0.05).changed, false);
    assert.equal(L.grow(state, 1, 0, 'width', 0.05).changed, false, 'one window');
    assert.equal('grid' in main, false, 'no grid outside a grid');
    assert.deepEqual(state, {ratio: 0.55, weights: []}, 'the state is not mutated');
});

scenario('grow height: a side window takes rows from its neighbors; the main one cannot', () => {
    const state = {ratio: 0.55, weights: []};
    assert.equal(L.grow(state, 4, 0, 'height', 0.05).changed, false);
    assert.equal(L.grow(state, 2, 1, 'height', 0.05).changed, false, 'alone in the column');
    const res = L.grow(state, 4, 2, 'height', 0.06);
    assert.ok(res.changed);
    assert.ok(Math.abs(res.weights[1] - (1 / 3 + 0.06)) < 1e-9);
    assert.ok(Math.abs(res.weights[0] - res.weights[2]) < 1e-9, 'both neighbors give the same');
    const rects = L.computeRects(4, AREA, {...OPTS, weights: res.weights});
    assert.ok(rects[2].height > rects[1].height && rects[2].height > rects[3].height);
    assertTiles(rects, AREA, 10, 'grown row');
});

scenario('grow in a grid changes the cell width in its row or the row height', () => {
    const state = {ratio: 0.55, weights: [], shape: [3, 2]};
    const w = L.grow(state, 5, 1, 'width', 0.1);
    assert.ok(w.changed && w.grid.cols[0][1] > w.grid.cols[0][0]);
    assert.deepEqual(w.grid.cols[1], [0.5, 0.5]);
    const h = L.grow(state, 5, 4, 'height', 0.1);
    assert.ok(h.changed && h.grid.rows[1] > h.grid.rows[0]);
    const rects = L.computeRects(5, AREA, {...OPTS, grid: {...w.grid, shape: [3, 2]}});
    assert.ok(rects[1].width > rects[0].width);
    assertTiles(rects, AREA, 10, 'grid grown');
    const alone = L.grow({ratio: 0.55, weights: [], shape: [2, 2, 1]}, 5, 4, 'width', 0.1);
    assert.equal(alone.changed, false, 'a cell alone in its row already has the full width');
});

scenario('repeated growing stops; repeated shrinking stops', () => {
    for (const [index, axis, sign] of [[0, 'width', 1], [1, 'width', 1], [2, 'height', 1], [2, 'height', -1]]) {
        let state = {ratio: 0.55, weights: []};
        let steps = 0;
        for (;;) {
            const res = L.grow(state, 4, index, axis, 0.05 * sign);
            if (!res.changed)
                break;
            state = {ratio: res.ratio, weights: res.weights};
            assert.ok(++steps < 50, `${axis} ${sign} never stops`);
        }
        assert.ok(steps > 0);
        assert.ok(Math.min(...state.weights) >= L.WEIGHT_MIN - 1e-9);
        assertTiles(L.computeRects(4, AREA, {...OPTS, ...state}), AREA, 10, `limit ${axis} ${sign}`);
    }
});

scenario('random layouts never overlap and always fill the area', () => {
    const rand = rng(20261122);
    for (let run = 0; run < 400; run++) {
        const n = 1 + Math.floor(rand() * 10);
        const area = {x: Math.floor(rand() * 3000), y: Math.floor(rand() * 60),
            width: 900 + Math.floor(rand() * 4000), height: 600 + Math.floor(rand() * 1600)};
        const gapIn = Math.floor(rand() * 33);
        const opts = {ratio: 0.2 + rand() * 0.6, weights: Array.from({length: n - 1}, () => 0.2 + rand()),
            gapIn, gapOut: OPTS.gapOut, maxStack: 1 + Math.floor(rand() * 5)};
        const rects = L.computeRects(n, area, opts);
        assert.equal(rects.length, n);
        assertTiles(rects, area, gapIn, `run ${run} n=${n}`);
    }
});

let failed = 0;
for (const [name, fn] of scenarios) {
    try {
        fn();
    } catch (e) {
        failed++;
        console.error(`FAIL ${name}\n  ${e.message}`);
    }
}
if (failed) {
    console.error(`${failed} of ${scenarios.length} Big Tiling layout scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling layout scenarios passed`);
