// SPDX-License-Identifier: GPL-3.0-or-later
//
// A small, safe calculator for Big Launcher: numbers, + - * / ^ %,
// parentheses and comma or dot decimals. No eval(). The input is capped, so
// the recursion depth is too.
//
// A number with a comma has a comma decimal ("1.234,5" is 1234.5); one with
// a single dot has a dot decimal. Results are written without thousands
// separators, so a copied result reads back as the same number.

const MAX_LENGTH = 120;

/** True when the text looks like arithmetic worth evaluating. */
export function looksLikeMath(text) {
    const t = String(text ?? '').trim();
    return t.length > 0 && t.length <= MAX_LENGTH &&
        /^[\d\s+\-*/×÷^%().,]+$/.test(t) && /\d/.test(t) && /[+\-*/×÷^%]/.test(t);
}

function tokenize(text) {
    const tokens = [];
    const s = text.replaceAll('×', '*').replaceAll('÷', '/');
    let i = 0;
    while (i < s.length) {
        const ch = s[i];
        if (/\s/.test(ch)) {
            i++;
        } else if (/[\d.,]/.test(ch)) {
            let j = i;
            while (j < s.length && /[\d.,]/.test(s[j]))
                j++;
            const raw = s.slice(i, j);
            // "1.234,5" -> 1234.5 ; "1,5" -> 1.5 ; "1.5" -> 1.5
            if ((raw.match(/,/g) ?? []).length > 1)
                throw new Error('bad number');
            const normalized = raw.includes(',') ? raw.replaceAll('.', '').replace(',', '.') : raw;
            if ((normalized.match(/\./g) ?? []).length > 1 || !/\d/.test(normalized))
                throw new Error('bad number');
            tokens.push({type: 'num', value: Number.parseFloat(normalized)});
            i = j;
        } else if ('+-*/^%()'.includes(ch)) {
            tokens.push({type: 'op', value: ch});
            i++;
        } else {
            throw new Error('bad character');
        }
    }
    return tokens;
}

/**
 * Evaluates an expression. Returns null when it is not valid arithmetic.
 *
 * @param {string} text
 * @returns {number|null}
 */
export function evaluate(text) {
    if (!looksLikeMath(text))
        return null;
    let tokens;
    try {
        tokens = tokenize(text);
    } catch {
        return null;
    }
    let pos = 0;
    const peek = () => tokens[pos];
    const take = () => tokens[pos++];

    // expr := term (('+'|'-') term)*
    // term := unary (('*'|'/'|'%') unary)*
    // unary := ('-'|'+') unary | power
    // power := primary ('^' unary)?
    // A sign binds looser than '^', as in math: -2^2 is -4.
    // primary := num | '(' expr ')'
    const expr = () => {
        let v = term();
        while (peek()?.type === 'op' && '+-'.includes(peek().value))
            v = take().value === '+' ? v + term() : v - term();
        return v;
    };
    const term = () => {
        let v = unary();
        while (peek()?.type === 'op' && '*/%'.includes(peek().value)) {
            const op = take().value;
            const rhs = unary();
            v = op === '*' ? v * rhs : op === '/' ? v / rhs : v % rhs;
        }
        return v;
    };
    const unary = () => {
        if (peek()?.type === 'op' && (peek().value === '-' || peek().value === '+'))
            return take().value === '-' ? -unary() : unary();
        return power();
    };
    const power = () => {
        const base = primary();
        if (peek()?.type === 'op' && peek().value === '^') {
            take();
            return base ** unary();
        }
        return base;
    };
    const primary = () => {
        const t = take();
        if (!t)
            throw new Error('end');
        if (t.type === 'num')
            return t.value;
        if (t.value === '(') {
            const v = expr();
            if (take()?.value !== ')')
                throw new Error('paren');
            return v;
        }
        throw new Error('unexpected');
    };

    try {
        const v = expr();
        if (pos !== tokens.length || !Number.isFinite(v))
            return null;
        return v;
    } catch {
        return null;
    }
}

/**
 * Formats a result in the user's locale, without thousands separators so it
 * can be pasted back. Very large or very small numbers use an exponent.
 *
 * @param {number} value
 * @param {string} locale a BCP 47 tag ("pt-BR"); unknown tags fall back to "en"
 * @returns {string}
 */
export function format(value, locale = 'en') {
    let decimal = '.';
    let tag = locale;
    try {
        decimal = (1.5).toLocaleString(tag).charAt(1);
    } catch {
        tag = 'en';
    }
    const abs = Math.abs(value);
    if (abs !== 0 && (abs >= 1e15 || abs < 1e-9)) {
        const [mantissa, exponent] = value.toExponential(9).split('e');
        // "1.250000000" -> "1.25"; "2.000000000" -> "2"
        let end = mantissa.length;
        while (mantissa.includes('.') && mantissa[end - 1] === '0')
            end--;
        if (mantissa[end - 1] === '.')
            end--;
        const trimmed = mantissa.slice(0, end).replace('.', decimal);
        return `${trimmed}e${exponent.replace('+', '')}`;
    }
    // Hide binary noise (0.1 + 0.2) where it can show.
    const shown = abs < 1e5 ? Math.round(value * 1e10) / 1e10 : value;
    return shown.toLocaleString(tag, {maximumFractionDigits: 10, useGrouping: false});
}
