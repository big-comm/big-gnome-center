// SPDX-License-Identifier: GPL-3.0-or-later
//
// Where a window dragged on a free workspace snaps: against a side it takes
// half of the screen, in a corner a quarter, at the top the whole screen.
// Pure: no GNOME imports, testable with node.

// Distance from the screen edge, in pixels, that counts as touching it.
export const EDGE = 24;
// Share of a side, from each end, that belongs to the corner.
const CORNER = 0.25;

/**
 * @param {{x, y, width, height}} monitor the whole monitor (the pointer can
 *   reach the top bar, which is outside the work area)
 * @param {{x, y, width, height}} area the work area the window fills
 * @param {number} px pointer
 * @param {number} py pointer
 * @returns {{zone: string, rect: {x, y, width, height}}|null}
 */
export function freeZone(monitor, area, px, py, edge = EDGE) {
    if (px < monitor.x || py < monitor.y ||
        px >= monitor.x + monitor.width || py >= monitor.y + monitor.height)
        return null;
    const left = px < monitor.x + edge;
    const right = px >= monitor.x + monitor.width - edge;
    // The top bar is the top edge too.
    const top = py < Math.max(monitor.y + edge, area.y + edge / 2);
    const bottom = py >= monitor.y + monitor.height - edge;
    const upper = py < monitor.y + monitor.height * CORNER;
    const lower = py >= monitor.y + monitor.height * (1 - CORNER);
    const first = px < monitor.x + monitor.width * CORNER;
    const last = px >= monitor.x + monitor.width * (1 - CORNER);

    let zone = null;
    if ((left && upper) || (top && first))
        zone = 'top-left';
    else if ((right && upper) || (top && last))
        zone = 'top-right';
    else if ((left && lower) || (bottom && first))
        zone = 'bottom-left';
    else if ((right && lower) || (bottom && last))
        zone = 'bottom-right';
    else if (left)
        zone = 'left';
    else if (right)
        zone = 'right';
    else if (top)
        zone = 'maximize';
    return zone ? {zone, rect: zoneRect(zone, area)} : null;
}

export function zoneRect(zone, a) {
    const halfW = Math.round(a.width / 2);
    const halfH = Math.round(a.height / 2);
    const west = {x: a.x, width: halfW};
    const east = {x: a.x + halfW, width: a.width - halfW};
    const north = {y: a.y, height: halfH};
    const south = {y: a.y + halfH, height: a.height - halfH};
    const full = {x: a.x, y: a.y, width: a.width, height: a.height};
    switch (zone) {
    case 'left': return {...west, y: a.y, height: a.height};
    case 'right': return {...east, y: a.y, height: a.height};
    case 'top-left': return {...west, ...north};
    case 'top-right': return {...east, ...north};
    case 'bottom-left': return {...west, ...south};
    case 'bottom-right': return {...east, ...south};
    default: return full;
    }
}
