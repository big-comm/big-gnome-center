// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {OVERLAY_NAME_PREFIX, ShellBlurSurface} from './shellBlurSurface.js';

const QUICK_SUBMENU_CLASS = 'frosted-glass-quick-submenu';
const LIGHT_STYLE_CLASS = 'frosted-glass-light';
const DESTROY_SIGNAL = Symbol('destroy-signal');
const THEME_RADIUS_KINDS = new Set([
    'panel',
    'dash-to-panel',
    'dash-to-dock',
    'quick-settings',
    'date-menu',
    'notification-banner',
    'system-dialog',
]);

const CORNER_RADII = {
    panel: 18,
    'dash-to-panel': 18,
    'dash-to-dock': 20,
    'layout-menu': 24,
    'quick-settings': 36,
    'date-menu': 28,
    'notification-banner': 16,
    'system-dialog': 24,
};

function styleClasses(actor) {
    try {
        return new Set((actor.get_style_class_name?.() ?? '').split(/\s+/).filter(Boolean));
    } catch (error) {
        return new Set();
    }
}

function findDescendants(root, predicate, maxDepth = 12) {
    const found = [];
    const seen = new WeakSet();
    const stack = [{actor: root, depth: 0}];
    while (stack.length) {
        const {actor, depth} = stack.pop();
        if (!actor || seen.has(actor) || depth > maxDepth)
            continue;
        seen.add(actor);
        if (predicate(actor))
            found.push(actor);
        let children = [];
        try {
            children = actor.get_children?.() ?? [];
        } catch (error) {
            continue;
        }
        for (const child of children)
            stack.push({actor: child, depth: depth + 1});
    }
    return found;
}

function findFirstDescendant(root, predicate, maxDepth = 12) {
    const seen = new WeakSet();
    const queue = [{actor: root, depth: 0}];
    while (queue.length) {
        const {actor, depth} = queue.shift();
        if (!actor || seen.has(actor) || depth > maxDepth)
            continue;
        seen.add(actor);
        if (predicate(actor))
            return actor;
        try {
            for (const child of actor.get_children?.() ?? [])
                queue.push({actor: child, depth: depth + 1});
        } catch (error) {
            // Actor may be disposed while a popup is closing.
        }
    }
    return null;
}

function relativeGeometry(actor, container) {
    const [actorX, actorY] = actor.get_transformed_position();
    const [containerX, containerY] = container.get_transformed_position();
    return {
        x: Math.round(actorX - containerX),
        y: Math.round(actorY - containerY),
        width: actor.width,
        height: actor.height,
    };
}

export class ShellSurfaces {
    constructor(getConfig) {
        this._getConfig = getConfig;
        this._records = new Map();
        this._quickSubmenus = new Map();
        this._destroyed = false;
        this._enabled = false;
        this._refreshId = 0;
        this._bannerRefreshId = 0;
        this._watches = new Map();
        this._dashToPanel = null;
        this._uiGroupSignal = 0;
    }

    enable() {
        if (this._enabled || this._destroyed)
            return;
        this._enabled = true;
        try {
            this._enable();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    _enable() {
        // Logout disposes the whole Shell UI while extensions stay enabled.
        // Stop listening then, or refreshes walk disposed actors.
        const uiGroup = Main.uiGroup;
        if (uiGroup) {
            this._uiGroupObject = uiGroup;
            this._uiGroupSignal = uiGroup.connect('destroy', () => {
                this._uiGroupSignal = 0;
                this._abandon();
            });
            // Docks, panels and layout menus join the stage as top-level
            // chrome; the overlays this class adds there are no news.
            for (const signal of ['child-added', 'child-removed']) {
                this._watch(uiGroup, signal, (_group, child) => {
                    if (!child?.name?.startsWith(OVERLAY_NAME_PREFIX))
                        this._queueRefresh();
                });
            }
        }
        this.refresh();
        this._watch(Main.layoutManager, 'monitors-changed', () => this._queueRefresh());
        this._watch(Main.layoutManager.modalDialogGroup, 'child-added',
            () => this._queueRefresh());
        const bannerBin = Main.messageTray?._bannerBin;
        for (const signal of ['child-added', 'child-removed'])
            this._watch(bannerBin, signal, () => this._queueBannerRefresh());
    }

    _watch(object, signal, callback) {
        if (!object)
            return;
        let signals = this._watches.get(object);
        if (signals?.has(signal))
            return;
        if (!signals) {
            signals = new Map();
            this._watches.set(object, signals);
            try {
                // Disconnect while the emitter is still alive, not after disposal.
                signals.set('destroy', object.connect('destroy', () => this._unwatch(object)));
            } catch (error) {
                // Only actors have a destroy signal.
            }
        }
        try {
            signals.set(signal, object.connect(signal, callback));
        } catch (error) {
            console.debug(`Frosted Glass: cannot watch ${signal}: ${error}`);
        }
    }

    _unwatch(object) {
        const signals = this._watches.get(object);
        this._watches.delete(object);
        for (const id of signals?.values() ?? []) {
            try {
                object.disconnect(id);
            } catch (error) {
                // Shell teardown may dispose the emitter first.
            }
        }
    }

    refresh() {
        if (this._destroyed)
            return;
        // The taskbar replaces its emitter on every enable and recreates its
        // panels on monitor changes.
        if (global.dashToPanel !== this._dashToPanel) {
            this._unwatch(this._dashToPanel);
            this._dashToPanel = global.dashToPanel ?? null;
            this._watch(this._dashToPanel, 'panels-created', () => this._queueRefresh());
        }
        const config = this._getConfig();
        const quickSubmenus = new Set();
        const targets = config.enabled
            ? this._discover(config, quickSubmenus)
            : new Map();

        this._syncQuickSubmenus(quickSubmenus, config.lightMode);

        for (const [actor, record] of this._records) {
            if (!targets.has(actor)) {
                this._records.delete(actor);
                this._destroySurface(record);
            }
        }

        for (const [actor, kind] of targets) {
            let surface = this._records.get(actor);
            try {
                if (!surface) {
                    const container = actor.get_parent?.();
                    if (!container)
                        continue;
                    surface = new ShellBlurSurface(actor, {
                        kind,
                        container,
                        cornerRadius: CORNER_RADII[kind] ?? 18,
                        themeCornerRadius: THEME_RADIUS_KINDS.has(kind),
                        geometryProvider: () => relativeGeometry(actor, container),
                    });
                    this._records.set(actor, surface);
                }
                surface.update(kind === 'layout-menu'
                    ? {
                        ...config,
                        lightMode: config.appLightMode,
                        brightness: config.appLightMode ? 1.0 : 0.9,
                    }
                    : (kind === 'panel' || kind === 'dash-to-panel') &&
                        Number.isFinite(config.panelTintOpacity)
                        ? {...config, tintOpacity: config.panelTintOpacity}
                    : kind === 'dash-to-dock' &&
                        Number.isFinite(config.dockTintOpacity)
                        ? {...config, tintOpacity: config.dockTintOpacity}
                    : config);
            } catch (error) {
                this._records.delete(actor);
                this._destroySurface(surface);
                console.warn(`Frosted Glass: cannot update ${kind} surface: ${error}`);
            }
        }
    }

    _destroySurface(surface) {
        try {
            surface?.destroy();
        } catch (error) {
            console.warn(`Frosted Glass: cannot release surface: ${error}`);
        }
    }

    _abandon() {
        // The surfaces' actors are going; release bookkeeping without
        // touching them. What the Shell keeps alive must not call back.
        this._stopSources();
        for (const object of [...this._watches.keys()])
            this._unwatch(object);
        this._destroyed = true;
        this._enabled = false;
        this._records.clear();
        this._quickSubmenus.clear();
        this._dashToPanel = null;
        this._uiGroupObject = null;
    }

    _stopSources() {
        const later = this._bannerRefreshId;
        this._bannerRefreshId = 0;
        if (later) {
            try {
                global.compositor.get_laters().remove(later);
            } catch (error) {
                console.debug(`Frosted Glass: cannot remove later: ${error}`);
            }
        }
        const id = this._refreshId;
        this._refreshId = 0;
        if (id) {
            try {
                GLib.source_remove(id);
            } catch (error) {
                console.debug(`Frosted Glass: cannot remove source: ${error}`);
            }
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._enabled = false;
        this._stopSources();
        if (this._uiGroupSignal) {
            try {
                this._uiGroupObject.disconnect(this._uiGroupSignal);
            } catch (error) {
                // Shell teardown may dispose the group first.
            }
            this._uiGroupSignal = 0;
        }
        this._uiGroupObject = null;
        for (const object of [...this._watches.keys()])
            this._unwatch(object);
        this._dashToPanel = null;
        const surfaces = [...this._records.values()];
        this._records.clear();
        for (const surface of surfaces)
            this._destroySurface(surface);
        this._syncQuickSubmenus(new Set(), false);
    }

    _queueRefresh() {
        if (this._destroyed || this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._refreshId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    // A banner slides in at once. Idle callbacks wait for the animation to
    // end, so GNOME's opaque card would show until the glass replaced it.
    _queueBannerRefresh() {
        if (this._destroyed || this._bannerRefreshId)
            return;
        this._bannerRefreshId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._bannerRefreshId = 0;
                if (!this._destroyed)
                    this.refresh();
                return false;
            });
    }

    _discover(config, quickSubmenus) {
        const targets = new Map();
        if (config.panelEnabled)
            this._discoverPanels(targets);
        if (config.dockEnabled)
            this._discoverDocks(targets);
        if (config.layoutMenusEnabled)
            this._discoverLayoutMenus(targets);
        if (config.quickSettingsEnabled)
            this._discoverQuickSettings(targets, quickSubmenus);
        if (config.calendarEnabled) {
            this._discoverDateMenu(targets);
            this._discoverNotificationBanner(targets);
        }
        if (config.systemDialogsEnabled)
            this._discoverSystemDialogs(targets);
        return targets;
    }

    _discoverPanels(targets) {
        const dashToPanelPanels = global.dashToPanel?.panels ?? [];
        const managedPanels = new Set(dashToPanelPanels
            .map(panelInfo => panelInfo?.panel)
            .filter(Boolean));

        if (Main.panel && !managedPanels.has(Main.panel))
            targets.set(Main.panel, 'panel');

        for (const panelInfo of dashToPanelPanels) {
            if (panelInfo?.get_parent?.())
                targets.set(panelInfo, 'dash-to-panel');
        }
    }

    // Docks and layout menus are top-level chrome. Walking the whole stage
    // would visit every overview icon on each refresh.
    _discoverDocks(targets) {
        for (const actor of Main.uiGroup?.get_children() ?? []) {
            if (actor.name !== 'dashtodockContainer')
                continue;
            const backgrounds = findDescendants(actor,
                child => styleClasses(child).has('dash-background'), 5);
            for (const background of backgrounds)
                targets.set(background, 'dash-to-dock');
        }
    }

    _discoverLayoutMenus(targets) {
        for (const actor of (Main.uiGroup?.get_children() ?? [])
            .filter(candidate => styleClasses(candidate).has('community-menu'))) {
            const contents = findDescendants(actor,
                child => styleClasses(child).has('popup-menu-content'), 5);
            if (contents.length) {
                for (const content of contents)
                    targets.set(content, 'layout-menu');
            } else {
                targets.set(actor, 'layout-menu');
            }
        }
    }

    _discoverQuickSettings(targets, quickSubmenus) {
        const panels = [Main.panel, ...(global.dashToPanel?.panels ?? [])];
        for (const panelInfo of panels) {
            const panel = panelInfo.panel ?? panelInfo;
            const menu = panel?.statusArea?.quickSettings?.menu;
            const root = menu?.actor ?? menu?._overlay;
            if (!root)
                continue;
            // Toggles added later bring their submenus here.
            this._watch(menu._overlay, 'child-added', () => this._queueRefresh());
            for (const submenu of findDescendants(root,
                candidate => styleClasses(candidate).has('quick-toggle-menu'), 10))
                quickSubmenus.add(submenu);
            const content = findFirstDescendant(root,
                candidate => styleClasses(candidate).has('quick-settings'), 7) ??
                findFirstDescendant(root,
                    candidate => styleClasses(candidate).has('popup-menu-content'), 7) ??
                root;
            targets.set(content, 'quick-settings');
        }
    }

    _syncQuickSubmenus(nextActors, lightMode) {
        for (const [actor, classes] of this._quickSubmenus) {
            if (!nextActors.has(actor)) {
                this._forgetQuickSubmenu(actor, classes);
                for (const [name, record] of classes) {
                    try {
                        if (actor.has_style_class_name(name) === record.applied) {
                            if (record.original)
                                actor.add_style_class_name(name);
                            else
                                actor.remove_style_class_name(name);
                        }
                    } catch (error) {
                        // Submenu may be disposed during a Shell rebuild.
                    }
                }
            }
        }
        for (const actor of nextActors) {
            let classes = this._quickSubmenus.get(actor);
            if (!classes) {
                classes = new Map();
                this._quickSubmenus.set(actor, classes);
                this._watchQuickSubmenu(actor, classes);
            }
            for (const [name, enabled] of [[QUICK_SUBMENU_CLASS, true], [LIGHT_STYLE_CLASS, lightMode]]) {
                try {
                    const current = actor.has_style_class_name(name);
                    if (current === enabled)
                        continue;
                    const previous = classes.get(name);
                    classes.set(name, {
                        original: previous && current === previous.applied ? previous.original : current,
                        applied: enabled,
                    });
                    if (enabled)
                        actor.add_style_class_name(name);
                    else
                        actor.remove_style_class_name(name);
                } catch (error) {
                    // Submenu may be disposed during a Shell rebuild.
                }
            }
        }
    }

    _watchQuickSubmenu(actor, classes) {
        try {
            // Shell rebuilds and logout dispose submenus behind our back; drop
            // them on destroy so no later refresh touches a disposed actor.
            const id = actor.connect('destroy', () => {
                if (this._quickSubmenus.get(actor) === classes)
                    this._quickSubmenus.delete(actor);
            });
            classes.set(DESTROY_SIGNAL, id);
        } catch (error) {
            // Only live actors expose the destroy signal.
        }
    }

    _forgetQuickSubmenu(actor, classes) {
        this._quickSubmenus.delete(actor);
        const id = classes.get(DESTROY_SIGNAL);
        classes.delete(DESTROY_SIGNAL);
        if (id) {
            try {
                actor.disconnect(id);
            } catch (error) {
                // Actor may already be disposed.
            }
        }
    }

    _discoverDateMenu(targets) {
        const panels = [Main.panel, ...(global.dashToPanel?.panels ?? [])];
        for (const panelInfo of panels) {
            const panel = panelInfo.panel ?? panelInfo;
            const dateMenu = panel?.statusArea?.dateMenu;
            const root = dateMenu?.menu?.actor;
            if (!root)
                continue;
            const content = dateMenu.menu.box ??
                findFirstDescendant(root,
                    candidate => styleClasses(candidate).has('datemenu-popover'), 5) ??
                findFirstDescendant(root,
                    candidate => styleClasses(candidate).has('popup-menu-content'), 5);
            if (content)
                targets.set(content, 'date-menu');
        }
    }

    _discoverNotificationBanner(targets) {
        const bannerBin = Main.messageTray?._bannerBin;
        const banner = Main.messageTray?._banner ??
            findFirstDescendant(bannerBin,
                candidate => styleClasses(candidate).has('notification-banner'), 2);
        // An open calendar hides the tray and shows the same banner later.
        if (banner)
            targets.set(banner, 'notification-banner');
    }

    _discoverSystemDialogs(targets) {
        const root = Main.layoutManager.modalDialogGroup;
        if (!root)
            return;
        for (const dialog of findDescendants(root,
            candidate => styleClasses(candidate).has('modal-dialog'), 10))
            targets.set(dialog, 'system-dialog');
    }
}
