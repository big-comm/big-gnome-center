// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ConnectionManager} from './connectionManager.js';
import {OverviewController} from './overviewController.js';
import {PowerMonitor} from './powerMonitor.js';
import {WindowStyles} from './windowStyles.js';

const FULL_BACKEND_MINIMUM_SHELL_MAJOR = 51;
const SHELL_MAJOR = Number.parseInt(Config.PACKAGE_VERSION.split('.')[0], 10);
const FULL_BACKEND_AVAILABLE = SHELL_MAJOR >= FULL_BACKEND_MINIMUM_SHELL_MAJOR;
const COMMUNITY_MENU_UUID = 'community-menu@communitybig.org';
const RUNTIME_SCHEMA = 'org.communitybig.layout-switcher.runtime';
const LIVE_EXTENSION_STATES = new Set([1, 8]);
const LIGHT_SHELL_MENU_LAYOUTS = new Set([1, 4]);
const MATERIAL_OPACITY_EXPONENT = 1.8;
// Blur strength follows Weber's law: every step grows the radius by the same
// ratio, so each looks like the same change. Step 1 already shows a slight
// 2 px blur and 100 reaches 128 px, where the backdrop is featureless. The
// default 63 gives 27 px; macOS materials use about 30 px, here 65.
const BLUR_RADIUS_MIN = 2;
const BLUR_RADIUS_MAX = 128;
// Scale 1 used 1.6 px per step.
const LEGACY_RADIUS_PER_STEP = 1.6;
const BLUR_SCALE_VERSION = 2;

function blurRadius(strength) {
    const step = Math.max(0, Math.min(100, strength));
    if (step === 0)
        return 0;
    return BLUR_RADIUS_MIN * (BLUR_RADIUS_MAX / BLUR_RADIUS_MIN) ** ((step - 1) / 99);
}

function blurStrength(radius) {
    if (!(radius > 0))
        return 0;
    const step = 1 + 99 * Math.log(radius / BLUR_RADIUS_MIN) /
        Math.log(BLUR_RADIUS_MAX / BLUR_RADIUS_MIN);
    return Math.max(1, Math.min(100, Math.round(step)));
}
const PANEL_OPACITY_DEFAULTS = new Map([
    ['BigGnome', 65],
    ['G-Unity', 70],
    ['Hybrid', 70],
    ['Desk UX', 65],
    ['Classic', 70],
    ['Minimal', 65],
]);
const DOCK_OPACITY_DEFAULTS = new Map([
    ['BigGnome', 77],
    ['G-Unity', 70],
]);

export default class FrostedGlassExtension extends Extension {
    enable() {
        if (this._settings || this._disabling)
            return;
        this._generation = (this._generation ?? 0) + 1;
        const generation = this._generation;
        const queueRefresh = () => {
            if (generation === this._generation)
                this._queueRefresh();
        };
        this._settings = this.getSettings();
        this._migrateBlurScale();
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._communityMenuSettings = new Gio.Settings({
            schema_id: 'org.gnome.shell.extensions.community-menu',
        });
        const runtimeSchema = Gio.SettingsSchemaSource.get_default()
            .lookup(RUNTIME_SCHEMA, true);
        this._runtimeSettings = runtimeSchema
            ? new Gio.Settings({settings_schema: runtimeSchema})
            : null;
        this._connections = new ConnectionManager();
        this._power = new PowerMonitor(queueRefresh);
        this._overview = new OverviewController(() => this._config());
        this._surfaces = null;

        this._connections.connect(this._settings, 'changed', queueRefresh);
        this._connections.connect(this._interfaceSettings,
            'changed::color-scheme', queueRefresh);
        this._connections.connect(this._communityMenuSettings,
            'changed::layout', queueRefresh);
        if (this._runtimeSettings) {
            this._connections.connect(this._runtimeSettings,
                'changed::active-layout', queueRefresh);
            this._connections.connect(this._runtimeSettings,
                'changed::panel-opacity-overrides', queueRefresh);
            if (this._runtimeSettings.settings_schema.has_key('dock-opacity-overrides')) {
                this._connections.connect(this._runtimeSettings,
                    'changed::dock-opacity-overrides', queueRefresh);
            }
        }
        this._connections.connect(global.settings,
            'changed::enabled-extensions', queueRefresh);
        this._connections.connect(global.settings,
            'changed::disabled-extensions', queueRefresh);
        this._overview.enable();
        if (FULL_BACKEND_AVAILABLE)
            void this._enableFullBackend(generation);
        this._syncWindowStyles();
    }

    disable() {
        if (this._disabling)
            return;
        this._disabling = true;
        this._generation = (this._generation ?? 0) + 1;
        const refreshId = this._refreshId;
        this._refreshId = 0;
        this._stopRoundedRetry?.();
        this._stopRoundedRetry = null;
        const connections = this._connections;
        const surfaces = this._surfaces;
        const overview = this._overview;
        const power = this._power;
        this._connections = null;
        this._surfaces = null;
        this._overview = null;
        this._power = null;
        this._interfaceSettings = null;
        this._communityMenuSettings = null;
        this._runtimeSettings = null;
        this._settings = null;
        const cleanup = (name, action) => {
            try {
                action();
            } catch (error) {
                console.warn(`Frosted Glass: ${name} cleanup failed: ${error}`);
            }
        };
        try {
            cleanup('refresh', () => {
                if (refreshId)
                    GLib.source_remove(refreshId);
            });
            cleanup('connections', () => connections?.disconnectAll());
            // Keep this shared writer: it serializes disable and re-enable requests.
            cleanup('window styles', () => this._windowStyles?.destroy());
            cleanup('surfaces', () => surfaces?.destroy());
            cleanup('overview', () => overview?.destroy());
            cleanup('power', () => power?.destroy());
            cleanup('native parameters', () => this._restoreNativeParameters());
        } finally {
            this._disabling = false;
        }
    }

    async _enableFullBackend(generation) {
        let surfaces = null;
        try {
            const {prepareRoundedBackend, hasRoundedBackend, retryRoundedBackend} =
                await import('./roundedBackend.js');
            if (!this._settings || this._generation !== generation)
                return;
            await prepareRoundedBackend();
            if (!this._settings || this._generation !== generation)
                return;
            this._liveBlurIsStable = hasRoundedBackend();
            if (!this._liveBlurIsStable) {
                this._stopRoundedRetry = retryRoundedBackend(() => {
                    this._stopRoundedRetry = null;
                    this._liveBlurIsStable = true;
                    this._queueRefresh();
                });
            }
            const {ShellSurfaces} = await import('./shellSurfaces.js');
            if (!this._settings || this._generation !== generation)
                return;

            surfaces = new ShellSurfaces(() => this._config());
            this._surfaces = surfaces;
            surfaces.enable();
            this._applyNativeParameters();
        } catch (error) {
            if (surfaces && this._surfaces === surfaces && this._generation === generation) {
                this._surfaces = null;
                try {
                    surfaces.destroy();
                } catch (cleanupError) {
                    console.warn(`Frosted Glass: backend cleanup failed: ${cleanupError}`);
                }
            }
            console.error(`Frosted Glass: cannot load GNOME 51 backend: ${error}`);
        }
    }

    _config() {
        const powerBehavior = this._settings.get_string('power-save-behavior');
        const savingPower = this._power?.isSavingPower ?? false;
        const requestedMode = this._settings.get_string('blur-mode');
        let mode = requestedMode === 'automatic' ? 'dynamic' : requestedMode;
        let enabled = this._settings.get_boolean('enabled');

        // Power saving picks the blur by itself; "keep" stores the dynamic choice.
        if (savingPower && powerBehavior === 'keep')
            mode = 'dynamic';
        else if (savingPower && powerBehavior === 'static')
            mode = 'static';
        else if (savingPower && powerBehavior === 'disable')
            enabled = false;

        // Windows are blurred by Mutter, which needs no library.
        const liveWindows = mode === 'dynamic';
        // Shell.BlurEffect redrawn inside a clip blurs its own previous frame
        // and flickers; the rounded blur library keeps the last whole blur.
        if (mode === 'dynamic' && !this._liveBlurIsStable)
            mode = 'static';

        const strength = this._settings.get_int('blur-strength');
        const opacityPercent = this._settings.get_int('glass-opacity');
        const materialOpacity = Math.pow(opacityPercent / 100, MATERIAL_OPACITY_EXPONENT);
        const appLightMode = this._interfaceSettings.get_string('color-scheme') !==
            'prefer-dark';
        const communityMenuActive = LIVE_EXTENSION_STATES.has(
            Main.extensionManager.lookup(COMMUNITY_MENU_UUID)?.state);
        const communityLayout = this._communityMenuSettings.get_enum('layout');
        const lightMode = appLightMode && communityMenuActive &&
            LIGHT_SHELL_MENU_LAYOUTS.has(communityLayout);
        return {
            enabled,
            windowsEnabled: FULL_BACKEND_AVAILABLE &&
                this._settings.get_boolean('windows-enabled'),
            panelEnabled: this._settings.get_boolean('panel-enabled'),
            dockEnabled: this._settings.get_boolean('dock-enabled'),
            layoutMenusEnabled: this._settings.get_boolean('layout-menus-enabled'),
            quickSettingsEnabled: this._settings.get_boolean('quick-settings-enabled'),
            calendarEnabled: this._settings.get_boolean('calendar-enabled'),
            systemDialogsEnabled: this._settings.get_boolean('system-dialogs-enabled'),
            overviewEnabled: this._settings.get_boolean('overview-enabled'),
            radius: blurRadius(strength),
            brightness: lightMode ? 1.0 : 0.9,
            tintOpacity: materialOpacity,
            panelTintOpacity: this._panelTintOpacity(),
            dockTintOpacity: this._dockTintOpacity(),
            materialOpacity,
            windowOpacity: opacityPercent,
            fullscreenGlass:
                this._settings.get_string('fullscreen-behavior') === 'keep',
            useAccentColor: this._settings.settings_schema.has_key('use-accent-color') &&
                this._settings.get_boolean('use-accent-color'),
            lightMode,
            appLightMode,
            mode,
            liveWindows,
        };
    }

    // Move a strength chosen on the old linear scale to the step with the
    // same radius, once, so the blur looks the same.
    _migrateBlurScale() {
        if (!this._settings.settings_schema.has_key('blur-scale') ||
            this._settings.get_int('blur-scale') >= BLUR_SCALE_VERSION)
            return;
        const chosen = this._settings.get_user_value('blur-strength');
        if (chosen)
            this._settings.set_int('blur-strength',
                blurStrength(chosen.unpack() * LEGACY_RADIUS_PER_STEP));
        this._settings.set_int('blur-scale', BLUR_SCALE_VERSION);
    }

    _panelTintOpacity() {
        if (!this._runtimeSettings)
            return null;
        const layout = this._runtimeSettings.get_string('active-layout');
        const fallback = PANEL_OPACITY_DEFAULTS.get(layout);
        if (fallback === undefined)
            return null;
        const overrides = this._runtimeSettings
            .get_value('panel-opacity-overrides')
            .deep_unpack();
        const percent = overrides[layout] ?? fallback;
        return Math.max(0, Math.min(100, percent)) / 100;
    }

    _dockTintOpacity() {
        if (!this._runtimeSettings)
            return null;
        if (!this._runtimeSettings.settings_schema.has_key('dock-opacity-overrides'))
            return null;
        const layout = this._runtimeSettings.get_string('active-layout');
        const fallback = DOCK_OPACITY_DEFAULTS.get(layout);
        if (fallback === undefined)
            return null;
        const overrides = this._runtimeSettings
            .get_value('dock-opacity-overrides')
            .deep_unpack();
        const percent = overrides[layout] ?? fallback;
        return Math.max(0, Math.min(100, percent)) / 100;
    }

    _queueRefresh() {
        if (!this._settings || this._disabling || this._refreshId)
            return;
        const generation = this._generation;
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._settings || this._generation !== generation || this._refreshId !== id)
                return GLib.SOURCE_REMOVE;
            this._refreshId = 0;
            this._applyNativeParameters();
            this._syncWindowStyles();
            this._surfaces?.refresh();
            this._overview?.refresh();
            return GLib.SOURCE_REMOVE;
        });
        this._refreshId = id;
    }

    _applyNativeParameters() {
        // Tune client-requested blur; never change window content or opacity.
        if (!FULL_BACKEND_AVAILABLE)
            return;
        const setter = global.compositor?.set_background_blur_params;
        if (typeof setter !== 'function')
            return;

        const config = this._config();
        if (!config.enabled || !config.windowsEnabled || !config.liveWindows) {
            this._restoreNativeParameters();
            return;
        }

        if (!this._nativeParametersChanged) {
            try {
                this._nativeParameters = global.compositor.get_background_blur_params();
            } catch (error) {
                return;
            }
            if (!Array.isArray(this._nativeParameters) ||
                this._nativeParameters.length !== 3 ||
                !this._nativeParameters.every(Number.isFinite))
                return;
            this._nativeParametersChanged = true;
        }
        try {
            const nativeRadius = Math.round(config.radius);
            setter.call(global.compositor, nativeRadius, 1.15, 0.008);
        } catch (error) {
            console.debug(`Frosted Glass: native blur parameters unavailable: ${error}`);
        }
    }

    _syncWindowStyles() {
        try {
            const localHelper = GLib.build_filenamev([
                this.path, '..', '..', '..', 'big-gnome-center', 'window_material.py',
            ]);
            const helperPath = typeof GLib.file_test !== 'function' || !GLib.FileTest ||
                GLib.file_test(localHelper, GLib.FileTest.IS_REGULAR)
                ? localHelper
                : '/usr/share/big-gnome-center/window_material.py';
            this._windowStyles ??= new WindowStyles(helperPath);
            const config = this._config();
            // Mutter 51 removed Meta.is_wayland_compositor().
            const wayland = Boolean(global.context?.get_wayland_compositor?.());
            this._windowStyles.refresh(FULL_BACKEND_AVAILABLE && wayland &&
                config.enabled && config.windowsEnabled && config.liveWindows &&
                config.radius > 0, config.windowOpacity, !config.fullscreenGlass);
        } catch (error) {
            // GTK integration must never interrupt Shell surface rendering.
            console.warn(`Frosted Glass window styles unavailable: ${error}`);
        }
    }

    _restoreNativeParameters() {
        if (!this._nativeParametersChanged)
            return;
        try {
            if (Array.isArray(this._nativeParameters))
                global.compositor?.set_background_blur_params?.(...this._nativeParameters);
        } catch (error) {
            // Compositor API is optional despite the GNOME 51 target.
        }
        this._nativeParametersChanged = false;
        this._nativeParameters = null;
    }
}
