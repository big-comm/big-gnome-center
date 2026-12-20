// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pure ranking for Big Launcher (no GNOME imports, testable with gjs).
// Matches like Omarchy's menu: prefix first, then word starts, initials
// ("gte" -> "Gnome Text Editor"), substrings and loose subsequences.

/** Lowercases and strips accents ("Configurações" -> "configuracoes"). */
export function normalize(text) {
    return String(text ?? '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .trim();
}

function words(text) {
    return normalize(text).split(/[^a-z0-9]+/).filter(Boolean);
}

function initials(text) {
    return words(text).map(w => w[0]).join('');
}

/** Characters of `q` appear in order in `s`; returns how spread they are, or -1. */
function subsequenceGaps(q, s) {
    let gaps = 0;
    let last = -1;
    for (const ch of q) {
        const at = s.indexOf(ch, last + 1);
        if (at < 0)
            return -1;
        if (last >= 0)
            gaps += at - last - 1;
        last = at;
    }
    return gaps;
}

/**
 * Scores one candidate. 0 means no match; higher is better.
 *
 * @param {string} query user text
 * @param {{name: string, extra?: string[]}} item name plus secondary terms
 * @returns {number}
 */
export function score(query, item) {
    const q = normalize(query);
    if (!q)
        return 1;
    const name = normalize(item.name);
    if (!name)
        return 0;
    if (name === q)
        return 1000;
    if (name.startsWith(q))
        return 900 - Math.min(100, name.length - q.length);
    const nameWords = words(item.name);
    if (nameWords.some(w => w.startsWith(q)))
        return 800 - nameWords.findIndex(w => w.startsWith(q));
    if (q.length >= 2 && initials(item.name).startsWith(q))
        return 750;
    const at = name.indexOf(q);
    if (at >= 0)
        return 600 - Math.min(100, at);
    const extra = (item.extra ?? []).map(normalize).filter(Boolean);
    if (extra.some(e => e.startsWith(q) || words(e).some(w => w.startsWith(q))))
        return 450;
    if (q.length >= 3) {
        const gaps = subsequenceGaps(q, name);
        if (gaps >= 0 && gaps <= name.length)
            return 300 - Math.min(250, gaps * 10);
    }
    if (extra.some(e => e.includes(q)))
        return 200;
    return 0;
}

/**
 * Which characters of `name` the query matched, for highlighting. Follows
 * the same order of tries as score(); a match found only in the secondary
 * terms highlights nothing.
 *
 * @param {string} query
 * @param {string} name
 * @returns {number[]} indexes into `name`
 */
export function positions(query, name) {
    const q = normalize(query).replace(/\s+/g, '');
    // Same length as `name`: accents are stripped one for one, no trimming.
    const n = String(name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    if (!q || n.length !== String(name ?? '').length)
        return [];
    const range = (from, len) => Array.from({length: len}, (_v, i) => from + i);
    const starts = [];
    for (let i = 0; i < n.length; i++) {
        if (/[a-z0-9]/.test(n[i]) && (i === 0 || !/[a-z0-9]/.test(n[i - 1])))
            starts.push(i);
    }
    if (n.startsWith(q))
        return range(0, q.length);
    const word = starts.find(s => n.startsWith(q, s));
    if (word !== undefined)
        return range(word, q.length);
    if (q.length >= 2 && starts.length >= q.length && starts.every((s, i) => i >= q.length || n[s] === q[i]))
        return starts.slice(0, q.length);
    const at = n.indexOf(q);
    if (at >= 0)
        return range(at, q.length);
    const found = [];
    let from = 0;
    for (const ch of q) {
        const i = n.indexOf(ch, from);
        if (i < 0)
            return [];
        found.push(i);
        from = i + 1;
    }
    return found;
}

/**
 * Ranks items. Ties keep the order of `items` (callers pass them sorted by
 * usage, so frequent apps win).
 *
 * @template T
 * @param {string} query
 * @param {T[]} items
 * @param {(item: T) => {name: string, extra?: string[]}} describe
 * @param {number} limit
 * @returns {T[]}
 */
export function rank(query, items, describe, limit) {
    return items
        .map((item, index) => ({item, index, s: score(query, describe(item))}))
        .filter(r => r.s > 0)
        .sort((a, b) => b.s - a.s || a.index - b.index)
        .slice(0, limit)
        .map(r => r.item);
}
