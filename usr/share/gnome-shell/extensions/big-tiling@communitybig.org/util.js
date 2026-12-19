// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small helpers shared by Big Tiling's modules. Pure: no GNOME imports,
// testable with node (the grab operations are passed in).

/** Maximized in either direction (a double-clicked edge maximizes one). */
export const isMaximized = w => w.maximized_horizontally || w.maximized_vertically;

/** A window's frame as a plain object. */
export function rectOf(w) {
    const r = w.get_frame_rect();
    return {x: r.x, y: r.y, width: r.width, height: r.height};
}

/** Two rectangles within tolerance pixels of each other on every side. */
export function sameRect(a, b, tolerance = 0) {
    return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance &&
        Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance;
}

/** The position, between start and start + length, that keeps size inside. */
export function clampInto(pos, size, start, length) {
    return Math.max(start, Math.min(pos, start + length - size));
}

// A side at least this share of the work area was stretched by a layout.
export const STRETCHED = 0.9;

export function looksStretched(size, area) {
    return size.width >= area.width * STRETCHED || size.height >= area.height * STRETCHED;
}

/**
 * 'mouse' or 'keyboard' for a window move, null for anything else. Holding
 * the move modifier gives MOVING_UNCONSTRAINED, still a mouse move.
 *
 * @param {number} op Meta.GrabOp value
 * @param {object} GrabOp Meta.GrabOp
 */
export function moveKind(op, GrabOp) {
    if (op === GrabOp.MOVING || op === GrabOp.MOVING_UNCONSTRAINED)
        return 'mouse';
    if (op === GrabOp.KEYBOARD_MOVING)
        return 'keyboard';
    return null;
}

const FALLBACK_COLOR = [168, 132, 255];

/** [r, g, b] (0..255) from "#rgb" or "#rrggbb"; the default lilac otherwise. */
export function parseColor(hex) {
    const h = String(hex ?? '').trim().replace(/^#/, '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    if (!/^[0-9a-f]{6}$/i.test(full))
        return [...FALLBACK_COLOR];
    const n = Number.parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** "rgba(r, g, b, a)" for St styles. */
export function rgba(hex, alpha) {
    const [r, g, b] = parseColor(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
