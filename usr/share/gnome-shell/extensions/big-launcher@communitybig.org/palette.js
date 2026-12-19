// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pure color work for Big Launcher (no GNOME imports, testable with node):
// a dark palette taken from the wallpaper's pixels, or built around one
// accent color.
//
// Hues are binned by how colorful they are. The strongest hue becomes the
// accent; a strong hue far from it (60° or more) colors the matched letters;
// the dark pixels give the ground.

const BINS = 36;

function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0)
        return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    let h;
    if (max === r)
        h = ((g - b) / d + 6) % 6;
    else if (max === g)
        h = (b - r) / d + 2;
    else
        h = (r - g) / d + 4;
    return [h * 60, s, l];
}

/** "#rrggbb" for a hue in degrees and saturation/lightness in 0..1. */
export function hslToHex(h, s, l) {
    const f = n => {
        const k = (n + h / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(255 * v).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

/** [r, g, b] from "#rgb" or "#rrggbb"; null when it is not a color. */
export function parseHex(hex) {
    const h = String(hex ?? '').trim().replace(/^#/, '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h.slice(0, 6);
    if (!/^[0-9a-f]{6}$/i.test(full))
        return null;
    const n = Number.parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** "rgba(r, g, b, a)" for St styles. */
export function rgba(hex, alpha) {
    const [r, g, b] = parseHex(hex) ?? [168, 132, 255];
    return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

function build(groundHue, groundSat, accentHue, accentSat, matchHue, matchSat) {
    return {
        ground: hslToHex(groundHue, groundSat, 0.095),
        surface: hslToHex(groundHue, groundSat * 0.9, 0.16),
        line: hslToHex(groundHue, groundSat * 0.8, 0.27),
        accent: hslToHex(accentHue, clamp(accentSat, 0.55, 0.85), 0.74),
        match: hslToHex(matchHue, clamp(matchSat, 0.5, 0.8), 0.64),
        text: hslToHex(accentHue, 0.55, 0.935),
        muted: hslToHex(groundHue, 0.1, 0.63),
    };
}

/**
 * Palette from raw pixels (a small copy of the wallpaper is enough).
 *
 * @param {Uint8Array|number[]} data RGB or RGBA rows
 * @param {number} width
 * @param {number} height
 * @param {number} rowstride bytes per row
 * @param {number} channels 3 or 4
 * @returns {object|null} null when there is nothing to read
 */
export function paletteFromPixels(data, width, height, rowstride, channels) {
    if (!data || width <= 0 || height <= 0)
        return null;
    const bins = Array.from({length: BINS}, () => ({w: 0, s: 0}));
    let darkX = 0, darkY = 0, darkSat = 0, darkCount = 0, count = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            if (i + 2 >= data.length)
                continue;
            const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            count++;
            const weight = s * s * (l > 0.2 && l < 0.85 ? 1 : 0.15);
            const bin = bins[Math.floor(h / (360 / BINS)) % BINS];
            bin.w += weight;
            bin.s += s * weight;
            if (l < 0.35) {
                darkX += Math.cos(h * Math.PI / 180) * s;
                darkY += Math.sin(h * Math.PI / 180) * s;
                darkSat += s;
                darkCount++;
            }
        }
    }
    if (!count)
        return null;
    const step = 360 / BINS;
    const smooth = bins.map((b, i) => ({
        h: i * step + step / 2,
        w: b.w + 0.5 * (bins[(i + 1) % BINS].w + bins[(i + BINS - 1) % BINS].w),
        s: b.w ? b.s / b.w : 0,
    }));
    const accent = smooth.reduce((best, b) => (b.w > best.w ? b : best), smooth[0]);
    const far = smooth
        .filter(b => hueDistance(b.h, accent.h) >= 60 && b.w > accent.w * 0.03)
        .sort((a, b) => b.w * (hueDistance(b.h, accent.h) / 180) ** 1.5 -
            a.w * (hueDistance(a.h, accent.h) / 180) ** 1.5);
    const match = far[0] ?? {h: (accent.h + 180) % 360, s: 0.5};
    const groundHue = darkCount ? (Math.atan2(darkY, darkX) * 180 / Math.PI + 360) % 360 : accent.h;
    const groundSat = darkCount ? Math.min(0.28, (darkSat / darkCount) * 0.6) : 0.12;
    return build(groundHue, groundSat, accent.h, accent.s, match.h, match.s);
}

/** Palette around one accent color (Big Tiling's glow, or a fixed color). */
export function paletteFromAccent(hex) {
    const [r, g, b] = parseHex(hex) ?? [168, 132, 255];
    const [h, s] = rgbToHsl(r, g, b);
    return build(h, Math.min(0.2, s * 0.3), h, s, (h + 150) % 360, 0.6);
}
