// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pure geometry of the launcher's cursor trail (no GNOME imports, testable
// with node). Numbers from Ghostty's cursor_warp shader: 360 ms, ease-out
// cubic, fading with exponent 0.75.

export const DURATION = 360;
const ease = x => 1 - (1 - x) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;

/** Convex hull of points (monotone chain), for the smear between two boxes. */
function hull(points) {
    const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of pts) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0)
            lower.pop();
        lower.push(p);
    }
    const upper = [];
    for (const p of pts.slice().reverse()) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0)
            upper.pop();
        upper.push(p);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const corners = r => [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]];

/** Where the trail is at `progress` (0..1): the tail box and the hull. */
export function trailShape(from, to, progress) {
    const p = Math.max(0, Math.min(1, progress));
    const e = ease(p);
    const tail = {
        x: lerp(from.x, to.x, e), y: lerp(from.y, to.y, e),
        w: lerp(from.w, to.w, e), h: lerp(from.h, to.h, e),
    };
    return {tail, fade: (1 - p) ** 0.75, polygon: hull([...corners(tail), ...corners(to)])};
}
