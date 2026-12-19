// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pure layout math for Big Tiling: no GNOME imports, so it can be tested
// with node. A layout is one main window on the left and a column of the
// others on the right; with more windows than the column holds (max-stack),
// or when minimum sizes do not fit, it becomes a grid of rows.

export const RATIO_MIN = 0.2;
export const RATIO_MAX = 0.8;
export const WEIGHT_MIN = 0.15;
// A window smaller than this is not usable; layouts that need one pay
// UNUSABLE, so any layout without such a window wins.
const USABLE_WIDTH = 280;
const USABLE_HEIGHT = 200;
const UNUSABLE = 10000;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Normalizes stack weights so they sum to 1, resetting them when the
 * window count changed.
 *
 * @param {number[]} weights current weights
 * @param {number} count number of stack windows
 * @returns {number[]}
 */
export function normalizeWeights(weights, count) {
    if (count <= 0)
        return [];
    if (!Array.isArray(weights) || weights.length !== count)
        return new Array(count).fill(1 / count);
    const sum = weights.reduce((a, b) => a + b, 0);
    return sum > 0 ? weights.map(w => w / sum) : new Array(count).fill(1 / count);
}

// A whole number from a setting; anything else counts as 0.
const int = value => Math.trunc(Number(value)) || 0;

/** The work area minus the outer gap. */
export function innerArea(area, gapOut) {
    const g = Math.max(0, int(gapOut));
    return {
        x: area.x + g,
        y: area.y + g,
        width: Math.max(1, area.width - 2 * g),
        height: Math.max(1, area.height - 2 * g),
    };
}

/**
 * Computes one rectangle per window.
 *
 * @param {number} n window count
 * @param {{x: number, y: number, width: number, height: number}} area work area
 * @param {{ratio: number, weights: number[], gapIn: number, gapOut: number, maxStack?: number,
 *   grid?: object, mins?: ({width: number, height: number}|null)[]}} opts
 * @returns {{x: number, y: number, width: number, height: number}[]}
 */
export function computeRects(n, area, opts) {
    if (n <= 0)
        return [];
    const gapIn = Math.max(0, int(opts.gapIn));
    const inner = innerArea(area, opts.gapOut);
    if (n === 1)
        return [inner];
    const mins = opts.mins ?? [];
    if (useGrid(n, inner, gapIn, opts))
        return gridRects(n, inner, gapIn, opts.grid, mins);

    const masterW = Math.round(masterWidth(inner, gapIn, opts.ratio, mins));
    const rects = [{x: inner.x, y: inner.y, width: masterW, height: inner.height}];

    const stackX = inner.x + masterW + gapIn;
    const stackW = inner.width - masterW - gapIn;
    const m = n - 1;
    const weights = normalizeWeights(opts.weights, m);
    const rows = split(inner.y, inner.height, gapIn, weights, mins.slice(1).map(x => x?.height ?? 0));
    for (const [y, h] of rows)
        rects.push({x: stackX, y, width: stackW, height: h});
    return rects;
}

function masterWidth(inner, gapIn, ratio, mins) {
    const r = clamp(ratio ?? 0.55, RATIO_MIN, RATIO_MAX);
    const stackMinW = Math.max(0, ...mins.slice(1).map(m => m?.width ?? 0));
    return fitSizes(inner.width - gapIn, [r, 1 - r], [mins[0]?.width ?? 0, stackMinW])[0];
}

/**
 * Pixels of known minimum sizes that the main window and side column
 * cannot give, plus UNUSABLE for each window left too small to use; 0 when
 * every window fits. Comparable with shapeCost().
 */
export function stackOverflow(n, inner, gapIn, opts) {
    const mins = opts.mins ?? [];
    if (n < 2)
        return 0;
    const masterW = masterWidth(inner, gapIn, opts.ratio, mins);
    const stackW = inner.width - masterW - gapIn;
    let over = Math.max(0, (mins[0]?.width ?? 0) - masterW) +
        Math.max(0, (mins[0]?.height ?? 0) - inner.height);
    const side = mins.slice(1, n);
    while (side.length < n - 1)
        side.push(null);
    const usable = inner.height - gapIn * (n - 2);
    const heights = fitSizes(usable, normalizeWeights(opts.weights, n - 1), side.map(m => m?.height ?? 0));
    side.forEach((m, i) => {
        over += Math.max(0, (m?.height ?? 0) - heights[i]);
        over += Math.max(0, (m?.width ?? 0) - stackW);
        if (heights[i] < USABLE_HEIGHT || stackW < USABLE_WIDTH)
            over += UNUSABLE;
    });
    if (masterW < USABLE_WIDTH)
        over += UNUSABLE;
    return over;
}

/**
 * True when the windows go in a grid: too many for the side column, or
 * their minimum sizes fit a grid better than the side column.
 *
 * @param {number} n window count
 * @param {{x: number, y: number, width: number, height: number}} inner area inside the outer gap
 * @param {number} gapIn space between windows
 * @param {{maxStack?: number, ratio?: number, weights?: number[], mins?: object[]}} opts
 * @returns {boolean}
 */
export function useGrid(n, inner, gapIn, opts) {
    if (isGrid(n, opts.maxStack))
        return true;
    const mins = opts.mins ?? [];
    if (n < 3 || !mins.some(m => m && (m.width || m.height)))
        return false;
    const over = stackOverflow(n, inner, gapIn, opts);
    return over > 0 && shapeCost(chooseShape(n, inner, gapIn, mins), inner, gapIn, mins) < over;
}

/**
 * True when there are too many windows for one side column. Then every
 * window gets an equal cell in a grid, so none is squeezed below the
 * minimum size apps usually ask for.
 *
 * @param {number} n window count
 * @param {number} maxStack windows allowed in the side column
 * @returns {boolean}
 */
export function isGrid(n, maxStack = 3) {
    return n - 1 > Math.max(1, int(maxStack));
}

/**
 * Rows and cells per row of the grid for n windows.
 *
 * @param {number} n window count
 * @param {boolean} landscape wider than tall
 * @returns {number[]} cells in each row
 */
export function gridShape(n, landscape = true) {
    let cols = Math.ceil(Math.sqrt(n));
    let rows = Math.ceil(n / cols);
    if (!landscape)
        [cols, rows] = [rows, cols];
    const shape = [];
    let left = n;
    for (let r = 0; r < rows && left > 0; r++) {
        shape.push(Math.min(cols, left));
        left -= shape[r];
    }
    return shape;
}

/**
 * Sizes proportional to `weights`, then adjusted so parts with a known
 * minimum get it, taken from parts that have room to spare. When the
 * minimums cannot all fit, the shortfall is shared as fairly as possible.
 *
 * @param {number} usable length to share
 * @param {number[]} weights normalized weights
 * @param {number[]} [mins] minimum length per part (0 = unknown)
 * @returns {number[]}
 */
export function fitSizes(usable, weights, mins = []) {
    const sizes = weights.map(w => usable * w);
    const need = sizes.map((_s, i) => Math.max(0, mins[i] ?? 0));
    const deficit = sizes.reduce((acc, s, i) => acc + Math.max(0, need[i] - s), 0);
    const slack = sizes.reduce((acc, s, i) => acc + Math.max(0, s - need[i]), 0);
    if (deficit <= 0 || slack <= 0)
        return sizes;
    const moved = Math.min(deficit, slack);
    return sizes.map((s, i) => s < need[i]
        ? s + (need[i] - s) / deficit * moved
        : s - (s - need[i]) / slack * moved);
}

function shapeWithCols(n, cols) {
    const shape = [];
    for (let left = n; left > 0; left -= cols)
        shape.push(Math.min(cols, left));
    return shape;
}

/**
 * Picks how many cells each grid row gets. Without known minimum sizes it
 * is the usual near-square grid; with them, the shape that leaves the
 * least overlap (ties keep the near-square one).
 *
 * @param {number} n window count
 * @param {{x: number, y: number, width: number, height: number}} inner area inside the outer gap
 * @param {number} gapIn space between cells
 * @param {({width: number, height: number}|null)[]} [mins] per window
 * @returns {number[]} cells in each row
 */
export function chooseShape(n, inner, gapIn, mins = []) {
    const base = gridShape(n, inner.width >= inner.height);
    if (!mins.some(m => m && (m.width || m.height)))
        return base;
    const cost = shape => shapeCost(shape, inner, gapIn, mins);
    let best = base;
    let bestCost = cost(base);
    for (let cols = 1; cols <= n; cols++) {
        const shape = shapeWithCols(n, cols);
        const c = cost(shape);
        if (c < bestCost - 0.5) {
            best = shape;
            bestCost = c;
        }
    }
    return best;
}

/**
 * Pixels of minimum size a grid shape cannot give, plus a large penalty
 * for each cell too small to use.
 */
function shapeCost(shape, inner, gapIn, mins = []) {
    const rowMins = [];
    let start = 0;
    let widthOverflow = 0;
    let tooSmall = 0;
    const usableH = inner.height - gapIn * (shape.length - 1);
    for (const count of shape) {
        const part = mins.slice(start, start + count);
        rowMins.push(Math.max(0, ...part.map(m => m?.height ?? 0)));
        const usableW = inner.width - gapIn * (count - 1);
        const widths = fitSizes(usableW, new Array(count).fill(1 / count), part.map(m => m?.width ?? 0));
        widths.forEach((w, i) => {
            widthOverflow += Math.max(0, (part[i]?.width ?? 0) - w);
            if (w < USABLE_WIDTH)
                tooSmall++;
        });
        start += count;
    }
    const heights = fitSizes(usableH, new Array(shape.length).fill(1 / shape.length), rowMins);
    let heightOverflow = 0;
    heights.forEach((h, r) => {
        heightOverflow += Math.max(0, rowMins[r] - h);
        if (h < USABLE_HEIGHT)
            tooSmall++;
    });
    return heightOverflow + widthOverflow + tooSmall * UNUSABLE;
}

/** Splits `total` (minus gaps) by weights, honoring known minimums. */
function split(start, total, gap, weights, mins) {
    const usable = total - gap * (weights.length - 1);
    const sizes = fitSizes(usable, weights, mins);
    const out = [];
    let pos = start;
    sizes.forEach((size, i) => {
        const last = i === sizes.length - 1;
        const length = last ? start + total - pos : Math.round(size);
        out.push([pos, length]);
        pos += length + gap;
    });
    return out;
}

/**
 * Grid cells, row by row; a short last row stretches to the full width.
 * Optional weights let the user resize rows and the cells of each row.
 *
 * @param {number} n window count
 * @param {{x: number, y: number, width: number, height: number}} inner area inside the outer gap
 * @param {number} gapIn space between cells
 * @param {{rows?: number[], cols?: number[][]}} [grid] weights
 * @returns {{x: number, y: number, width: number, height: number}[]}
 */
function gridRects(n, inner, gapIn, grid = {}, mins = []) {
    const shape = grid.shape?.length && grid.shape.reduce((a, b) => a + b, 0) === n
        ? grid.shape : chooseShape(n, inner, gapIn, mins);
    const starts = shape.map((_c, r) => shape.slice(0, r).reduce((a, b) => a + b, 0));
    const rowMins = shape.map((count, r) =>
        Math.max(0, ...mins.slice(starts[r], starts[r] + count).map(m => m?.height ?? 0)));
    const rows = split(inner.y, inner.height, gapIn, normalizeWeights(grid.rows, shape.length), rowMins);
    const rects = [];
    shape.forEach((count, r) => {
        const colMins = mins.slice(starts[r], starts[r] + count).map(m => m?.width ?? 0);
        const cols = split(inner.x, inner.width, gapIn, normalizeWeights(grid.cols?.[r], count), colMins);
        const [y, height] = rows[r];
        for (const [x, width] of cols)
            rects.push({x, y, width, height});
    });
    return rects;
}

/** Row and column of cell `index` in a grid shape. */
export function gridCell(shape, index) {
    let r = 0;
    while (r < shape.length && index >= shape[r]) {
        index -= shape[r];
        r++;
    }
    return [r, index];
}

/**
 * Moves the shared edge of a pair in a weights list. The arrow moves the
 * edge nearest to it: inside the list the edge after `k` for "forward",
 * the edge before `k` for "backward"; at the ends, the only edge there is.
 */
function moveEdge(weights, k, forward, step) {
    const n = weights.length;
    if (n < 2)
        return null;
    let pair;
    if (forward)
        pair = k < n - 1 ? [k, k + 1] : [k - 1, k];
    else
        pair = k > 0 ? [k - 1, k] : [k, k + 1];
    const delta = forward ? step : -step;
    const a = weights[pair[0]] + delta;
    const b = weights[pair[1]] - delta;
    if (a < WEIGHT_MIN || b < WEIGHT_MIN)
        return null;
    const out = weights.slice();
    out[pair[0]] = a;
    out[pair[1]] = b;
    return out;
}

/**
 * Finds the nearest rectangle in a direction.
 *
 * @param {{x: number, y: number, width: number, height: number}[]} rects
 * @param {number} index source rectangle
 * @param {'left'|'right'|'up'|'down'} dir
 * @returns {number} target index, or -1
 */
export function neighbor(rects, index, dir) {
    const a = rects[index];
    if (!a)
        return -1;
    const slack = 4;
    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    let best = -1;
    let bestScore = Infinity;
    rects.forEach((b, j) => {
        if (j === index)
            return;
        let gap, overlap, offAxis;
        if (dir === 'right' || dir === 'left') {
            gap = dir === 'right' ? b.x - (a.x + a.width) : a.x - (b.x + b.width);
            overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
            offAxis = Math.abs(b.y + b.height / 2 - acy);
        } else {
            gap = dir === 'down' ? b.y - (a.y + a.height) : a.y - (b.y + b.height);
            overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
            offAxis = Math.abs(b.x + b.width / 2 - acx);
        }
        if (gap < -slack)
            return;
        const score = Math.max(0, gap) + (overlap > 0 ? 0 : 100000) + offAxis * 0.01;
        if (score < bestScore) {
            bestScore = score;
            best = j;
        }
    });
    return best;
}

/**
 * Moves the edge nearest to the arrow in the arrow's direction.
 *
 * @param {{ratio: number, weights: number[], grid?: {rows: number[], cols: number[][]},
 *   shape?: number[], landscape?: boolean}} state layout state (not mutated); shape is
 *   the grid's cells per row when the layout is a grid
 * @param {number} n window count
 * @param {number} index focused window index
 * @param {'left'|'right'|'up'|'down'} dir
 * @param {number} step fraction of the area per press
 * @param {number} maxStack windows allowed in the side column
 * @returns {{ratio: number, weights: number[], grid?: object, changed: boolean}}
 */
export function resize(state, n, index, dir, step = 0.05, maxStack = 3) {
    let ratio = state.ratio;
    let weights = normalizeWeights(state.weights, Math.max(0, n - 1)).slice();
    const out = changed => ({ratio, weights, changed});
    if (n < 2)
        return out(false);

    if (state.shape || isGrid(n, maxStack)) {
        const shape = state.shape ?? gridShape(n, state.landscape ?? true);
        const [r, c] = gridCell(shape, index);
        const grid = {
            rows: normalizeWeights(state.grid?.rows, shape.length),
            cols: shape.map((count, i) => normalizeWeights(state.grid?.cols?.[i], count)),
        };
        const horizontal = dir === 'left' || dir === 'right';
        const moved = horizontal
            ? moveEdge(grid.cols[r], c, dir === 'right', step)
            : moveEdge(grid.rows, r, dir === 'down', step);
        if (!moved)
            return {ratio, weights, grid: state.grid, changed: false};
        if (horizontal)
            grid.cols[r] = moved;
        else
            grid.rows = moved;
        return {ratio, weights, grid, changed: true};
    }

    if (dir === 'left' || dir === 'right') {
        const next = clamp(ratio + (dir === 'right' ? step : -step), RATIO_MIN, RATIO_MAX);
        const changed = next !== ratio;
        ratio = next;
        return out(changed);
    }

    // In the column, the edge between two windows moves.
    if (index === 0)
        return out(false);
    const moved = moveEdge(weights, index - 1, dir === 'down', step);
    if (!moved)
        return out(false);
    weights = moved;
    return out(true);
}

/**
 * Gives one weight `delta` more (or less), taken from (or given to) the
 * others in proportion; no weight goes below `min`.
 *
 * @param {number[]} weights normalized weights
 * @param {number} index the weight that changes
 * @param {number} delta fraction to add (negative to remove)
 * @param {number} [min] smallest weight allowed
 * @returns {number[]|null} new weights, or null when nothing can change
 */
export function growWeight(weights, index, delta, min = WEIGHT_MIN) {
    const n = weights.length;
    if (n < 2 || index < 0 || index >= n)
        return null;
    const own = weights[index];
    if (delta > 0) {
        const room = weights.reduce((acc, w, i) => acc + (i === index ? 0 : Math.max(0, w - min)), 0);
        const take = Math.min(delta, room);
        if (take < 1e-6)
            return null;
        return weights.map((w, i) => i === index ? own + take : w - Math.max(0, w - min) / room * take);
    }
    const give = Math.min(-delta, own - min);
    if (give < 1e-6)
        return null;
    const rest = 1 - own;
    return weights.map((w, i) => i === index ? own - give
        : w + (rest > 0 ? w / rest : 1 / (n - 1)) * give);
}

/**
 * Makes the focused window wider or taller (negative `delta`: smaller),
 * taking the space from its neighbors.
 *
 * @param {{ratio: number, weights: number[], grid?: object, shape?: number[], landscape?: boolean}} state
 *   layout state (not mutated); `shape` set when the windows are in a grid
 * @param {number} n window count
 * @param {number} index focused window index
 * @param {'width'|'height'} axis
 * @param {number} delta fraction of the area per press
 * @param {number} maxStack windows allowed in the side column
 * @returns {{ratio: number, weights: number[], grid?: object, changed: boolean}}
 */
export function grow(state, n, index, axis, delta, maxStack = 3) {
    const ratio = state.ratio;
    const weights = normalizeWeights(state.weights, Math.max(0, n - 1));
    // Like resize(), `grid` is returned only for a grid change.
    const unchanged = {ratio, weights, changed: false};
    if (n < 2)
        return unchanged;

    if (state.shape || isGrid(n, maxStack)) {
        const shape = state.shape ?? gridShape(n, state.landscape ?? true);
        const [r, c] = gridCell(shape, index);
        const grid = {
            rows: normalizeWeights(state.grid?.rows, shape.length),
            cols: shape.map((count, i) => normalizeWeights(state.grid?.cols?.[i], count)),
        };
        const next = axis === 'width'
            ? growWeight(grid.cols[r], c, delta)
            : growWeight(grid.rows, r, delta);
        if (!next)
            return unchanged;
        if (axis === 'width')
            grid.cols[r] = next;
        else
            grid.rows = next;
        return {ratio, weights, grid, changed: true};
    }

    if (axis === 'width') {
        // The main window grows to the right; a side window grows the column.
        const next = clamp(ratio + (index === 0 ? delta : -delta), RATIO_MIN, RATIO_MAX);
        return {ratio: next, weights, changed: Math.abs(next - ratio) > 1e-9};
    }
    // The main window already takes the full height.
    if (index === 0)
        return unchanged;
    const next = growWeight(weights, index - 1, delta);
    return next ? {ratio, weights: next, changed: true} : unchanged;
}
