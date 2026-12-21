// SPDX-License-Identifier: GPL-3.0-or-later
//
// The color of the focus ring and of the drop preview: the one chosen in the
// settings, or the system's accent when the user asked to follow it.

import St from 'gi://St';

function themeContext() {
    return St.ThemeContext.get_for_stage(global.stage);
}

/** "#rrggbb" of the color to draw with. */
export function borderColor(settings) {
    if (!settings.get_boolean('border-follow-accent'))
        return settings.get_string('border-color');
    const [accent] = themeContext().get_accent_color();
    return `#${[accent.red, accent.green, accent.blue]
        .map(c => c.toString(16).padStart(2, '0')).join('')}`;
}

/** Calls `callback` after St took a new accent, until `owner` lets go. */
export function watchAccent(callback, owner) {
    themeContext().connectObject('changed', callback, owner);
}

export function unwatchAccent(owner) {
    themeContext().disconnectObject(owner);
}
