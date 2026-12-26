// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

import {DockSurfaceManager, State} from './dockSurface.js';

import {ComponentHost} from './componentHost.js';
import {DockActorFactory} from './dockActorFactory.js';
import {DockAppActions} from './dockAppActions.js';
import {DockAppMenuFactory} from './dockAppIconMenu.js';
import {DockAppMenuActions} from './dockAppMenuActions.js';
import {DockAppModel} from './dockAppModel.js';
import {DockHoverEffects} from './dockHoverEffects.js';
import {DockNotificationBadges} from './dockNotificationBadges.js';
import {DockNotificationMonitor} from './dockNotificationMonitor.js';
import {PanelController} from './dockPanelController.js';
import {DockPlacement} from './dockPlacement.js';
import {DockRunningIndicators} from './dockRunningIndicators.js';
import {DockVisibilityModes} from './dockVisibilityModes.js';

const DOCK_UUID = 'community-dock@communitybig.org';
const DOCK_SCHEMA = 'org.gnome.shell.extensions.dash-to-dock';
const PANEL_SCHEMA = 'org.communitybig.panel-and-dock';
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const DARK_DOCK_BACKGROUND_COLOR = 'rgb(24, 25, 31)';
const LIGHT_DOCK_BACKGROUND_COLOR = 'rgb(247, 248, 252)';

export class DockRuntime {
    constructor(extension) {
        this._managerGeneration = 0;
        this._host = new ComponentHost(extension, DOCK_UUID, {
            name: 'Big Gnome Center Dock',
            version: 1,
        }, 'dock');
        this._settings = this._host.getSettings(DOCK_SCHEMA);
        this._panelSettings = this._host.getSettings(PANEL_SCHEMA);
        this._actorFactory = new DockActorFactory();
        this._host.createDockActor = params => this._actorFactory.create(params);
        this._host.appActions = new DockAppActions();
        this._host.appMenuFactory = new DockAppMenuFactory();
        this._host.appMenuActions = new DockAppMenuActions();
        this._host.appModel = new DockAppModel();
        this._host.hoverEffects = new DockHoverEffects(
            dash => this._dockIsShown(dash),
        );
        this._host.notificationBadges = new DockNotificationBadges();
        this._host.placement = new DockPlacement(
            this._settings,
        );
        this._host.visibilityModes = new DockVisibilityModes(
            this._settings,
        );
        this._host.createIndicatorController = manager => {
            this._host.runningIndicators = new DockRunningIndicators(
                this._settings,
                manager,
                this._indicator,
            );
            return this._host.runningIndicators;
        };
        this._host.createPanelController = () => new PanelController(
            this._host,
            () => this._manager?._allDocks ?? [],
        );
    }

    activate(profile, indicator, hover, magnificationIntensity, opacity, panelOpacity,
        dockSize, visibility, menuSide, skipStartupOverview,
        dockPadding = profile?.dockPadding ?? 4, dockLength = profile?.dockLength ?? 90,
        dockScroll = false) {
        if (this._destroyed)
            throw new Error('Dock runtime is destroyed');
        if (this._activating || this._deactivating)
            throw new Error('Dock lifecycle operation already pending');
        if (!this._active && DockSurfaceManager.getDefault())
            throw new Error('Dock manager already owned');
        this._profile = profile;
        this._indicator = indicator;
        this._hover = hover;
        this._magnificationIntensity = magnificationIntensity;
        this._opacity = opacity;
        this._panelOpacity = panelOpacity;
        this._iconSize = dockSize;
        this._dockPadding = Number.isInteger(dockPadding) ? dockPadding : 4;
        this._dockLength = Number.isInteger(dockLength) ? dockLength : 90;
        this._dockScroll = Boolean(dockScroll);
        this._visibility = visibility;
        this._menuSide = menuSide;
        this._skipStartupOverview = skipStartupOverview;
        this._host.layout = profile.layout;
        this._host.skipStartupOverview = skipStartupOverview;
        if (this._active) {
            this._applyIndicator(indicator);
            this._applyHover(hover, magnificationIntensity);
            this._applyOpacity(opacity);
            this._applyPanelOpacity(panelOpacity);
            this._applyIconSize(dockSize);
            this._host.visibilityModes.apply(visibility);
            this._applyMenuSide(menuSide);
            return;
        }

        this._activating = true;
        this._needsCleanup = true;
        try {
            this._applyProfile(profile);
            this._applyIndicator(indicator);
            this._applyHover(hover, magnificationIntensity);
            this._applyOpacity(opacity);
            this._applyPanelOpacity(panelOpacity);
            this._applyIconSize(dockSize);
            this._host.visibilityModes.apply(visibility);
            this._applyMenuSide(menuSide);
            this._host.notificationsMonitor = new DockNotificationMonitor(
                this._settings,
            );
            this._stylesheetAttempted = true;
            this._host.loadStylesheet();
            this._enableSurfaces();
            this._active = true;
        } catch (error) {
            this._activating = false;
            this.deactivate();
            throw error;
        } finally {
            this._activating = false;
            if (this._deactivateRequested) {
                this._deactivateRequested = false;
                this.deactivate();
            }
            if (this._destroyed)
                this._disposeSettings();
        }
    }

    destroy() {
        this._destroyed = true;
        this.deactivate();
        if (!this._activating && !this._deactivating)
            this._disposeSettings();
    }

    _disposeSettings() {
        this._settings = null;
        this._panelSettings = null;
        this._interfaceSettings = null;
    }

    deactivate() {
        if (this._deactivating)
            return;
        // Finish synchronous construction before releasing its resources.
        if (this._activating) {
            this._deactivateRequested = true;
            return;
        }
        if (!this._needsCleanup)
            return;
        this._needsCleanup = false;
        this._active = false;
        this._deactivating = true;
        try {
            this._disableSurfaces();
            if (this._stylesheetAttempted) {
                this._stylesheetAttempted = false;
                this._cleanup('stylesheet', () => this._host.unloadStylesheet());
            }
            this._cleanup('notifications', () => this._destroyNotificationsMonitor());
        } finally {
            delete this._host.runningIndicators;
            this._profile = null;
            this._indicator = null;
            this._hover = null;
            this._magnificationIntensity = null;
            this._opacity = null;
            this._panelOpacity = null;
            this._iconSize = null;
            this._dockPadding = null;
            this._dockLength = null;
            this._dockScroll = false;
            this._visibility = null;
            this._menuSide = null;
            this._skipStartupOverview = null;
            delete this._host.layout;
            delete this._host.menuSide;
            delete this._host.skipStartupOverview;
            this._deactivating = false;
            if (this._destroyed)
                this._disposeSettings();
        }
    }

    _cleanup(resource, callback) {
        try {
            callback();
        } catch (error) {
            console.warn(`[layout-switcher-runtime] Dock ${resource} cleanup failed: ${error}`);
        }
    }

    diagnostics() {
        const docks = this._manager?._allDocks ?? [];
        return {
            active: Boolean(this._active && this._manager),
            profile: this._profile?.layout ?? '',
            indicator: this._host.runningIndicators?.style() ?? this._indicator ?? '',
            hover: this._host.hoverEffects.effect(),
            magnificationIntensity: this._host.hoverEffects.intensity(),
            hoverState: this._host.hoverEffects.diagnostics(),
            opacity: this._opacity ?? null,
            panelOpacity: this._panelOpacity ?? null,
            iconSize: this._iconSize ?? null,
            dockPadding: this._dockPadding ?? null,
            dockLength: this._dockLength ?? null,
            dockScroll: Boolean(this._dockScroll),
            managerGeneration: this._managerGeneration,
            visibility: this._host.visibilityModes.mode(),
            extended: this._host.placement.extended(),
            menuSide: this._menuSide,
            skipStartupOverview: this._skipStartupOverview,
            panel: this._panelController?.diagnostics() ?? {},
            desktopBridge:
                this._manager?.desktopIconsUsableArea?.diagnostics() ?? {},
            actors: docks.map(dock => this._actorDiagnostics(dock)),
        };
    }

    notificationBottomOffset(monitorIndex) {
        if (!this._active)
            return 0;
        const dock = this._manager?._allDocks?.find(candidate =>
            candidate?.monitorIndex === monitorIndex);
        if (dock?.position !== 2)
            return 0;
        return Math.max(0, Math.ceil(dock.height ?? 0));
    }

    _enableSurfaces() {
        if (this._manager)
            return;

        const previousManager = DockSurfaceManager.getDefault();
        try {
            const manager = new DockSurfaceManager(this._host);
            this._manager = manager;
            this._indicatorController =
                this._host.createIndicatorController(manager);
            this._panelController = this._host.createPanelController();
            this._docksReadyId = manager.connect?.('docks-ready',
                () => this._applyDockPadding()) ?? 0;
            this._applyDockPadding();
            this._managerGeneration++;
        } catch (error) {
            // The constructor publishes itself before all setup completes.
            const partialManager = DockSurfaceManager.getDefault();
            if (!previousManager && partialManager?.extension === this._host)
                this._manager = partialManager;
            throw error;
        }
    }

    _disableSurfaces() {
        const manager = this._manager;
        const panel = this._panelController;
        const indicators = this._indicatorController;
        const docksReadyId = this._docksReadyId;
        this._docksReadyId = 0;
        this._manager = null;
        this._panelController = null;
        this._indicatorController = null;
        if (docksReadyId && manager?.disconnect)
            this._cleanup('docks-ready signal', () => manager.disconnect(docksReadyId));
        this._cleanup('padding', () => this._clearDockPadding(manager));
        this._cleanup('hover', () => this._host.hoverEffects.releaseAll());
        this._cleanup('panel', () => panel?.destroy());
        this._cleanup('indicators', () => indicators?.destroy());
        this._cleanup('manager', () => manager?.destroy());
    }

    _actorDiagnostics(dock) {
        const actor = dock?._box ?? dock;
        const background = dock?.dash?._background;
        const menu = dock?.dash?._showAppsIcon;
        const orderedMenuSide = this._menuSideFromOrder(dock, menu);
        const [menuX] = menu?.get_transformed_position?.() ?? [null];
        const [dockX] = actor?.get_transformed_position?.() ?? [null];
        const backgroundColor = background
            ? background.get_theme_node().get_background_color()
            : null;
        return {
            monitor: dock?.monitorIndex ?? -1,
            edge: this._sideName(dock?._position),
            x: Math.round(actor?.x ?? 0),
            y: Math.round(actor?.y ?? 0),
            width: Math.round(actor?.width ?? 0),
            height: Math.round(actor?.height ?? 0),
            visible: Boolean(actor?.visible),
            mapped: Boolean(actor?.mapped),
            opacity: backgroundColor
                ? Math.round(backgroundColor.alpha * 100 / 255)
                : null,
            iconSize: Math.round(dock?.dash?.iconSize ?? 0),
            menuX: Number.isFinite(menuX) ? Math.round(menuX) : null,
            menuSide: orderedMenuSide ||
                (Number.isFinite(menuX) && Number.isFinite(dockX)
                ? menuX + menu.width / 2 < dockX + actor.width / 2
                    ? 'left'
                    : 'right'
                : ''),
        };
    }

    _menuSideFromOrder(dock, menu) {
        const parent = menu?.get_parent?.();
        const children = parent?.get_children?.() ?? [];
        const menuIndex = children.indexOf(menu);
        if (menuIndex < 0)
            return '';
        for (const anchor of [dock?.dash?._scrollView, dock?.dash?._box]) {
            const anchorIndex = children.indexOf(anchor);
            if (anchorIndex >= 0)
                return menuIndex < anchorIndex ? 'left' : 'right';
        }
        return '';
    }

    _dockIsShown(dash) {
        const dock = this._manager?._allDocks
            ?.find(candidate => candidate?.dash === dash);
        return dock?.getDockState?.() === State.SHOWN;
    }

    _sideName(side) {
        return {
            0: 'top',
            1: 'right',
            2: 'bottom',
            3: 'left',
        }[side] ?? 'unknown';
    }

    _applyIndicator(indicator) {
        const style = ['dot', 'hybrid', 'desk-ux'].includes(indicator)
            ? indicator
            : 'dot';
        this._settings.set_enum('running-indicator-style', 0);
        this._host.runningIndicators?.setStyle(style);
    }

    _applyHover(hover, magnificationIntensity) {
        const effect = ['lift', 'magnify'].includes(hover) ? hover : 'default';
        this._host.hoverEffects.setEffect(effect, magnificationIntensity);
        for (const dock of this._manager?._allDocks ?? [])
            this._host.hoverEffects.applyStyle(dock.dash);
    }

    _dockBackgroundColor() {
        try {
            if (!this._interfaceSettings && typeof Gio !== 'undefined')
                this._interfaceSettings = new Gio.Settings({schema_id: INTERFACE_SCHEMA});
            const scheme = this._interfaceSettings?.get_string?.('color-scheme');
            return scheme && scheme !== 'prefer-dark'
                ? LIGHT_DOCK_BACKGROUND_COLOR
                : DARK_DOCK_BACKGROUND_COLOR;
        } catch (error) {
            return DARK_DOCK_BACKGROUND_COLOR;
        }
    }

    _applyOpacity(opacity) {
        if (!Number.isInteger(opacity))
            return;
        const settings = this._settings;
        settings.set_boolean('custom-background-color', true);
        settings.set_string('background-color', this._dockBackgroundColor());
        settings.set_enum('transparency-mode', 1);
        settings.set_double('background-opacity', opacity / 100);
    }

    _applyPanelOpacity(opacity) {
        if (!Number.isInteger(opacity))
            return;
        this._panelOpacity = Math.max(0, Math.min(100, opacity));
        this._panelSettings.set_uint('panel-opacity', this._panelOpacity);
    }

    _applyIconSize(iconSize) {
        const settings = this._settings;
        if (typeof settings.set_boolean === 'function') {
            if (typeof this._profile?.dockShrink === 'boolean')
                settings.set_boolean('custom-theme-shrink', this._profile.dockShrink);
            settings.set_boolean('icon-size-fixed', Boolean(this._dockScroll));
        }
        if (Number.isInteger(iconSize))
            settings.set_int('dash-max-icon-size', iconSize);
        if (Number.isFinite(this._dockLength) && typeof settings.set_double === 'function') {
            const fraction = Math.max(0.5, Math.min(1.0, this._dockLength / 100));
            settings.set_double('height-fraction', fraction);
        }
        this._applyDockPadding();
    }

    _applyDockPadding() {
        const pad = Number.isInteger(this._dockPadding)
            ? Math.max(0, Math.min(24, this._dockPadding))
            : 0;
        for (const dock of this._manager?._allDocks ?? []) {
            const container = dock?.dash?._dashContainer;
            if (!container?.set_style)
                continue;
            if (pad <= 0) {
                container.set_style(null);
                continue;
            }
            const first = Math.floor(pad / 2);
            const second = pad - first;
            const horizontal = dock?._position === 0 || dock?._position === 2 ||
                Boolean(dock?.dash?._isHorizontal);
            container.set_style(horizontal
                ? `padding-top: ${first}px; padding-bottom: ${second}px;`
                : `padding-left: ${first}px; padding-right: ${second}px;`);
        }
    }

    _clearDockPadding(manager) {
        for (const dock of manager?._allDocks ?? [])
            dock?.dash?._dashContainer?.set_style?.(null);
    }

    _applyProfile(profile) {
        this._host.placement.apply(profile?.edge, profile?.extended);
    }

    _applyMenuSide(menuSide) {
        this._host.menuSide = ['left', 'right'].includes(menuSide)
            ? menuSide
            : null;
        this._manager?.updateMenuSide();
    }

    _destroyNotificationsMonitor() {
        const monitor = this._host.notificationsMonitor;
        delete this._host.notificationsMonitor;
        monitor?.destroy();
    }
}
