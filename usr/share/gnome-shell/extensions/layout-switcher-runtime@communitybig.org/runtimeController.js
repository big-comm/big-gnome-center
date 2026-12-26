// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DockRuntime} from './dockRuntime.js';
import {profileForLayout, RuntimeSurface} from './layoutProfiles.js';
import {NativePanelOpacityIntegration} from './nativePanelOpacityIntegration.js';
import {RegionUpdateWatchdog} from './regionUpdateWatchdog.js';
import {ShellPopoverThemeIntegration} from './shellPopoverThemeIntegration.js';
import {StartupOverviewIntegration} from './startupOverviewIntegration.js';
import {TaskbarRuntime} from './taskbarRuntime.js';

const RUNTIME_SCHEMA = 'org.communitybig.layout-switcher.runtime';

export const RUNTIME_BUILD = 116;

export class RuntimeController {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        if (this._settings)
            return;

        const schema = this._lookupRuntimeSchema();
        if (!schema) {
            console.error(`[layout-switcher-runtime] missing schema ${RUNTIME_SCHEMA}`);
            return;
        }

        this._dock = new DockRuntime(this._extension);
        this._taskbar = new TaskbarRuntime(this._extension);
        this._nativePanelOpacity = new NativePanelOpacityIntegration();
        this._shellPopoverTheme = new ShellPopoverThemeIntegration();
        this._startupOverview = new StartupOverviewIntegration();
        this._regionUpdates = new RegionUpdateWatchdog();
        this._regionUpdates.enable();
        this._enabled = true;
        this._syncPromise = Promise.resolve();
        this._settings = new Gio.Settings({settings_schema: schema});
        this._positionSupported = schema.has_key('dock-position-overrides');
        this._paddingSupported = schema.has_key('dock-padding-overrides');
        this._lengthSupported = schema.has_key('dock-length-overrides');
        this._scrollSupported = schema.has_key('dock-scroll-overrides');
        const startupProfile = profileForLayout(
            this._settings.get_string('active-layout'));
        this._shellPopoverTheme.enable();
        this._shellPopoverTheme.apply(startupProfile.layout);
        this._startupOverview.apply(
            this._skipStartupOverviewForProfile(startupProfile));
        const settings = this._settings;
        this._settingsChangedIds = [
            'active-layout',
            'dock-hover-overrides',
            'dock-position-overrides',
            'dock-magnification-overrides',
            'dock-menu-side-overrides',
            'dock-opacity-overrides',
            'dock-size-overrides',
            'dock-padding-overrides',
            'dock-length-overrides',
            'dock-scroll-overrides',
            'dock-visibility-overrides',
            'indicator-style-overrides',
            'panel-height-overrides',
            'panel-opacity-overrides',
            'panel-visibility-overrides',
            'skip-startup-overview-overrides',
        ].filter(key => schema.has_key(key)).map(key => this._settings.connect(
            `changed::${key}`,
            () => {
                if (this._settings === settings)
                    this._queueSync();
            },
        ));
        this._queueSync();
        console.info(`[layout-switcher-runtime] build ${RUNTIME_BUILD} ready`);
    }

    disable() {
        this._enabled = false;
        this._syncGeneration = (this._syncGeneration ?? 0) + 1;
        const settings = this._settings;
        const signalIds = this._settingsChangedIds ?? [];
        const components = [
            ['dock', this._dock, 'destroy'],
            ['taskbar', this._taskbar, 'destroy'],
            ['native panel', this._nativePanelOpacity, 'destroy'],
            ['popover theme', this._shellPopoverTheme, 'destroy'],
            ['startup overview', this._startupOverview, 'destroy'],
            ['region updates', this._regionUpdates, 'destroy'],
        ];
        this._settingsChangedIds = [];
        this._activeProfile = null;
        this._dock = null;
        this._taskbar = null;
        this._nativePanelOpacity = null;
        this._shellPopoverTheme = null;
        this._startupOverview = null;
        this._regionUpdates = null;
        this._settings = null;
        this._syncPromise = null;
        for (const id of signalIds) {
            try {
                settings.disconnect(id);
            } catch (error) {
                console.warn(`[layout-switcher-runtime] signal cleanup failed: ${error}`);
            }
        }
        for (const [name, component, method] of components) {
            try {
                component?.[method]();
            } catch (error) {
                console.warn(`[layout-switcher-runtime] ${name} cleanup failed: ${error}`);
            }
        }
    }

    _queueSync() {
        if (!this._enabled || !this._settings)
            return;
        const generation = (this._syncGeneration ?? 0) + 1;
        this._syncGeneration = generation;
        this._syncPromise = this._syncPromise
            .then(() => this._syncProfile(generation))
            .catch(error => console.error(
                `[layout-switcher-runtime] profile activation failed: ${error.stack ?? error}`,
            ));
    }

    async _syncProfile(generation) {
        if (!this._enabled || !this._settings || generation !== this._syncGeneration)
            return;

        const profile = this._profileForLayout(this._settings.get_string('active-layout'));
        const indicator = this._indicatorForProfile(profile);
        const hover = this._hoverForProfile(profile);
        const magnificationIntensity = this._magnificationForProfile(profile);
        const visibility = this._visibilityForProfile(profile);
        const dockOpacity = this._dockOpacityForProfile(profile);
        const dockSize = this._dockSizeForProfile(profile);
        const dockPadding = this._dockPaddingForProfile(profile);
        const dockLength = this._dockLengthForProfile(profile);
        const dockScroll = this._dockScrollForProfile(profile);
        const panelOpacity = this._panelOpacityForProfile(profile);
        const panelVisibility = this._panelVisibilityForProfile(profile);
        const panelHeight = this._panelHeightForProfile(profile);
        const menuSide = this._menuSideForProfile(profile);
        const skipStartupOverview = this._skipStartupOverviewForProfile(profile);
        const dockProfileChanged = this._activeProfile?.layout !== profile.layout ||
            this._activeProfile?.edge !== profile.edge;
        this._activeProfile = null;
        this._shellPopoverTheme.apply(profile.layout);
        this._startupOverview.apply(skipStartupOverview);

        if (profile.surface === RuntimeSurface.DOCK) {
            this._nativePanelOpacity.deactivate();
            this._taskbar.deactivate();
            if (dockProfileChanged)
                this._dock.deactivate();
            this._dock.activate(
                profile, indicator, hover, magnificationIntensity, dockOpacity,
                panelOpacity, dockSize, visibility, menuSide, skipStartupOverview,
                dockPadding, dockLength, dockScroll);
        } else if (profile.surface === RuntimeSurface.TASKBAR) {
            this._nativePanelOpacity.deactivate();
            this._dock.deactivate();
            const taskbar = this._taskbar;
            await taskbar.activate(
                profile, indicator, hover, panelOpacity,
                panelVisibility, panelHeight);
            if (!this._enabled || generation !== this._syncGeneration) {
                if (this._taskbar === taskbar)
                    taskbar.deactivate();
                return;
            }
        } else if (profile.surface === RuntimeSurface.NATIVE) {
            this._dock.deactivate();
            this._taskbar.deactivate();
            this._nativePanelOpacity.activate(panelOpacity, panelVisibility);
        } else {
            throw new Error(`Unsupported runtime surface: ${profile.surface}`);
        }
        this._activeProfile = profile;
    }

    _profileForLayout(layout) {
        const profile = profileForLayout(layout);
        if (profile.surface !== RuntimeSurface.DOCK || !this._positionSupported)
            return profile;
        const positions = profile.layout === 'BigGnome'
            ? ['bottom', 'left', 'right'] : ['left', 'right'];
        const edge = this._settings.get_value('dock-position-overrides')
            .deep_unpack()[profile.layout];
        return positions.includes(edge) ? {...profile, edge} : profile;
    }

    _indicatorForProfile(profile) {
        if (profile.indicator === 'none')
            return 'none';
        const overrides = this._settings
            .get_value('indicator-style-overrides')
            .deep_unpack();
        return overrides[profile.layout] ?? profile.indicator;
    }

    _hoverForProfile(profile) {
        const overrides = this._settings
            .get_value('dock-hover-overrides')
            .deep_unpack();
        const effect = overrides[profile.layout] ?? profile.hover;
        if (effect === 'magnify' && profile.surface === RuntimeSurface.DOCK)
            return effect;
        return ['default', 'lift'].includes(effect) ? effect : 'default';
    }

    _magnificationForProfile(profile) {
        if (profile.surface !== RuntimeSurface.DOCK)
            return null;
        const overrides = this._settings
            .get_value('dock-magnification-overrides')
            .deep_unpack();
        const intensity = overrides[profile.layout] ??
            profile.magnificationIntensity ?? 40;
        return Math.max(20, Math.min(60, intensity));
    }

    _visibilityForProfile(profile) {
        const overrides = this._settings
            .get_value('dock-visibility-overrides')
            .deep_unpack();
        return overrides[profile.layout] ?? profile.visibility ?? 'intelligent';
    }

    _dockOpacityForProfile(profile) {
        if (profile.dockOpacity === undefined)
            return undefined;
        const overrides = this._settings
            .get_value('dock-opacity-overrides')
            .deep_unpack();
        const opacity = overrides[profile.layout] ?? profile.dockOpacity;
        return Math.max(0, Math.min(100, opacity));
    }

    _lookupRuntimeSchema() {
        const defaultSource = Gio.SettingsSchemaSource.get_default();
        const extPath = this._extension?.path;
        if (extPath && typeof GLib !== 'undefined' &&
            typeof Gio.SettingsSchemaSource.new_from_directory === 'function') {
            try {
                const schemaDir = GLib.build_filenamev([extPath, 'schemas']);
                const compiled = GLib.build_filenamev([schemaDir, 'gschemas.compiled']);
                if (GLib.file_test(compiled, GLib.FileTest.IS_REGULAR)) {
                    const localSource = Gio.SettingsSchemaSource.new_from_directory(
                        schemaDir, defaultSource, false);
                    const localSchema = localSource?.lookup(RUNTIME_SCHEMA, true);
                    if (localSchema)
                        return localSchema;
                }
            } catch (error) {
                console.warn(`[layout-switcher-runtime] local schema lookup failed: ${error}`);
            }
        }
        return defaultSource.lookup(RUNTIME_SCHEMA, true);
    }

    _dockSizeForProfile(profile) {
        if (profile.dockSize === undefined)
            return undefined;
        const overrides = this._settings
            .get_value('dock-size-overrides')
            .deep_unpack();
        const size = overrides[profile.layout] ?? profile.dockSize;
        return Math.max(20, Math.min(64, size));
    }

    _dockPaddingForProfile(profile) {
        if (profile.surface !== RuntimeSurface.DOCK)
            return undefined;
        const fallback = profile.dockPadding ?? 4;
        if (!this._paddingSupported)
            return fallback;
        const overrides = this._settings
            .get_value('dock-padding-overrides')
            .deep_unpack();
        const padding = overrides[profile.layout] ?? fallback;
        return Math.max(0, Math.min(24, padding));
    }

    _dockLengthForProfile(profile) {
        if (profile.surface !== RuntimeSurface.DOCK)
            return undefined;
        const fallback = profile.dockLength ?? 90;
        if (!this._lengthSupported)
            return fallback;
        const overrides = this._settings
            .get_value('dock-length-overrides')
            .deep_unpack();
        const length = overrides[profile.layout] ?? fallback;
        return Math.max(50, Math.min(100, length));
    }

    _dockScrollForProfile(profile) {
        if (profile.surface !== RuntimeSurface.DOCK)
            return false;
        if (!this._scrollSupported)
            return Boolean(profile.dockScroll);
        const overrides = this._settings
            .get_value('dock-scroll-overrides')
            .deep_unpack();
        return Boolean(overrides[profile.layout] ?? profile.dockScroll);
    }

    _panelVisibilityForProfile(profile) {
        const overrides = this._settings
            .get_value('panel-visibility-overrides')
            .deep_unpack();
        return overrides[profile.layout] ?? profile.panelVisibility ?? 'always-visible';
    }

    _panelOpacityForProfile(profile) {
        if (profile.panelOpacity === undefined)
            return undefined;
        const overrides = this._settings
            .get_value('panel-opacity-overrides')
            .deep_unpack();
        const opacity = overrides[profile.layout] ?? profile.panelOpacity;
        return Math.max(0, Math.min(100, opacity));
    }

    _panelHeightForProfile(profile) {
        if (profile.panelHeight === undefined)
            return undefined;
        const overrides = this._settings
            .get_value('panel-height-overrides')
            .deep_unpack();
        const panelHeight = overrides[profile.layout] ?? profile.panelHeight;
        return Math.max(32, Math.min(56, panelHeight));
    }

    _menuSideForProfile(profile) {
        if (profile.layout !== 'BigGnome' || profile.edge !== 'bottom')
            return null;
        const overrides = this._settings
            .get_value('dock-menu-side-overrides')
            .deep_unpack();
        const side = overrides[profile.layout] ?? profile.menuSide;
        return ['left', 'right'].includes(side) ? side : 'right';
    }

    _skipStartupOverviewForProfile(profile) {
        const overrides = this._settings
            .get_value('skip-startup-overview-overrides')
            .deep_unpack();
        return overrides[profile.layout] ?? profile.skipStartupOverview;
    }

    _panelActorHeightForProfile(profile) {
        const panelHeight = this._panelHeightForProfile(profile);
        if (panelHeight === undefined)
            return profile.actorHeight;
        return panelHeight + profile.actorHeight - profile.panelHeight;
    }

    notificationBottomOffset(monitorIndex) {
        if (this._activeProfile?.surface === RuntimeSurface.DOCK)
            return this._dock?.notificationBottomOffset(monitorIndex) ?? 0;
        if (this._activeProfile?.surface === RuntimeSurface.TASKBAR)
            return this._taskbar?.notificationBottomOffset(monitorIndex) ?? 0;
        return 0;
    }

    diagnostics() {
        const profile = this._activeProfile ??
            this._profileForLayout(this._settings?.get_string('active-layout') ?? '');
        return {
            build: RUNTIME_BUILD,
            enabled: Boolean(this._enabled),
            layout: profile.layout,
            expected: {
                surface: profile.surface,
                edge: profile.edge,
                extended: profile.extended,
                labels: profile.labels,
                indicator: this._indicatorForProfile(profile),
                hover: this._hoverForProfile(profile),
                magnificationIntensity: this._magnificationForProfile(profile),
                opacity: profile.surface === RuntimeSurface.DOCK
                    ? this._dockOpacityForProfile(profile)
                    : this._panelOpacityForProfile(profile),
                iconSize: this._dockSizeForProfile(profile),
                dockPadding: this._dockPaddingForProfile(profile),
                dockLength: this._dockLengthForProfile(profile),
                dockScroll: this._dockScrollForProfile(profile),
                visibility: profile.surface === RuntimeSurface.DOCK
                    ? this._visibilityForProfile(profile)
                    : this._panelVisibilityForProfile(profile),
                actorHeight: this._panelActorHeightForProfile(profile),
                menuSide: this._menuSideForProfile(profile),
                skipStartupOverview: this._skipStartupOverviewForProfile(profile),
            },
            shellPopoverTheme: this._shellPopoverTheme?.diagnostics() ?? {},
            startupOverview: this._startupOverview?.diagnostics() ?? {},
            nativePanelOpacity: this._nativePanelOpacity?.diagnostics() ?? {},
            regionUpdates: this._regionUpdates?.diagnostics() ?? {},
            dock: this._dock?.diagnostics() ?? {active: false, actors: []},
            taskbar: this._taskbar?.diagnostics() ?? {active: false, actors: []},
        };
    }
}
