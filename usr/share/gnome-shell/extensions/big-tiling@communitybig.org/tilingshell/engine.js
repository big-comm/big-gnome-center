/*!
 * Tiling Shell: advanced and modern window management for GNOME
 *
 * Copyright (C) 2025 Domenico Ferraro
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Embedded Tiling Shell v18.0 engine adapter for Big Tiling.
// Runs on free workspaces and yields to Big Tiling's native TilingManager on
// Super+T tiled workspaces. Edge-tiling override is coordinated centrally by
// big-tiling/extension.js via options.syncEdgeTiling().

import { Gio, GLib, Meta } from "./gi/ext.js";
import * as Config from "resource:///org/gnome/shell/misc/config.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { logger } from "./utils/logger.js";
import {
  filterUnfocusableWindows,
  getMonitors,
  getWindows,
  isFractionalScalingEnabled,
  squaredEuclideanDistance
} from "./utils/ui.js";
import { TilingManager } from "./components/tilingsystem/tilingManager.js";
import Settings from "./settings/settings.js";
import SignalHandling from "./utils/signalHandling.js";
import GlobalState from "./utils/globalState.js";
import Indicator from "./indicator/indicator.js";
import DBus from "./dbus.js";
import KeyBindings, { KeyBindingsDirection, FocusSwitchDirection } from "./keybindings.js";
import SettingsOverride from "./settings/settingsOverride.js";
import { ResizingManager } from "./components/tilingsystem/resizeManager.js";
import OverriddenWindowMenu from "./components/window_menu/overriddenWindowMenu.js";
import { WindowBorderManager } from "./components/windowBorder/windowBorderManager.js";
import TilingShellWindowManager from "./components/windowManager/tilingShellWindowManager.js";
import OverriddenAltTab from "./components/altTab/overriddenAltTab.js";
import { LayoutSwitcherPopup } from "./components/layoutSwitcher/layoutSwitcher.js";
import { unmaximizeWindow } from "./utils/gnomesupport.js";
import { RaiseTogetherManager } from "./components/raiseTogether/raiseTogetherManager.js";

const debug = logger("engine");

const DIR_TO_KEYBINDING = {
  left: KeyBindingsDirection.LEFT,
  right: KeyBindingsDirection.RIGHT,
  up: KeyBindingsDirection.UP,
  down: KeyBindingsDirection.DOWN
};

export function openBigGnomeCenterTiling() {
  try {
    Gio.Subprocess.new(
      ["big-gnome-center", "--page", "tiling"],
      Gio.SubprocessFlags.NONE
    );
  } catch (e) {
    console.warn(`Big Tiling: failed to open Big Gnome Center: ${e.message}`);
  }
}

export class TilingShellEngine {
  constructor(extension, gioSettings, options = {}) {
    this._extension = extension;
    this._gioSettings = gioSettings;
    this._isNativeTiledWorkspace = options.isNativeTiledWorkspace ?? (() => false);
    this._onOpenPreferences = options.onOpenPreferences ?? openBigGnomeCenterTiling;
    this._syncEdgeTiling = options.syncEdgeTiling ?? (() => {});
    this._getReservedAccels = options.getReservedAccels ?? (() => new Set());
    this._enabled = false;
    this._signals = null;
    this._fractionalScalingEnabled = false;
    this._tilingManagers = [];
    this._indicator = null;
    this._dbus = null;
    this._keybindings = null;
    this._resizingManager = null;
    this._windowBorderManager = null;
    this._raiseTogetherManager = null;
  }

  get enabled() {
    return this._enabled;
  }

  get wantsEdgeTilingDisabled() {
    return this._enabled && Boolean(this._gioSettings?.get_boolean(Settings.KEY_ACTIVE_SCREEN_EDGES));
  }

  createIndicator() {
    const tilingshellDir = GLib.build_filenamev([this._extension.path, "tilingshell"]);
    this._indicator = new Indicator(tilingshellDir, `${this._extension.uuid}-tilingshell`);
    this._indicator.enableScaling = !this._fractionalScalingEnabled;
    this._indicator.enable();
    this._signals?.connect(this._indicator, "open-preferences", () => this._onOpenPreferences());
  }

  _validateSettings() {
    if (Settings.LAST_VERSION_NAME_INSTALLED === "17.0") {
      debug("apply compatibility changes");
      Settings.WINDOW_USE_CUSTOM_BORDER_COLOR = Settings.ENABLE_WINDOW_BORDER;
    }
    if (Settings.LAST_VERSION_NAME_INSTALLED !== "17.3") {
      debug("apply compatibility changes for 17.3");
      const forward = Settings.gioSetting.get_strv(Settings.SETTING_CYCLE_LAYOUTS);
      if (forward.length > 0 && forward[0]) {
        Settings.gioSetting.set_strv(Settings.SETTING_CYCLE_LAYOUTS_BACKWARD, [
          `<Shift>${forward[0]}`
        ]);
      }
    }
  }

  _onInstall() {
    const gnomeMajor = Number(Config.PACKAGE_VERSION.split(".")[0]);
    Settings.WINDOW_USE_CUSTOM_BORDER_COLOR = gnomeMajor < 47;
  }

  enable() {
    if (this._enabled) return;
    this._enabled = true;
    if (this._signals) this._signals.disconnect();
    this._signals = new SignalHandling();
    Settings.initialize(this._gioSettings);
    if (Settings.LAST_VERSION_NAME_INSTALLED === "0") {
      this._onInstall();
      const versionName = this._extension.metadata?.["version-name"] || "18.0";
      Settings.LAST_VERSION_NAME_INSTALLED = versionName;
    }
    this._validateSettings();
    TilingShellWindowManager.get();
    this._fractionalScalingEnabled = isFractionalScalingEnabled(
      new Gio.Settings({ schema: "org.gnome.mutter" })
    );
    if (this._keybindings) this._keybindings.destroy();
    this._keybindings = new KeyBindings(this._gioSettings, {
      manageNatives: false,
      getReservedAccels: this._getReservedAccels
    });
    if (Main.layoutManager._startingUp) {
      this._signals.connect(Main.layoutManager, "startup-complete", () => {
        if (!this._enabled) return;
        this._createTilingManagers();
        this._setupSignals();
      });
    } else {
      this._createTilingManagers();
      this._setupSignals();
    }
    this._resizingManager = new ResizingManager();
    this._resizingManager.enable();
    if (this._windowBorderManager) this._windowBorderManager.destroy();
    this._windowBorderManager = new WindowBorderManager(!this._fractionalScalingEnabled);
    this._windowBorderManager.enable();
    this._raiseTogetherManager = new RaiseTogetherManager();
    this._raiseTogetherManager.enable();
    this.createIndicator();
    if (this._dbus) this._dbus.disable();
    this._dbus = new DBus();
    this._dbus.enable(this);
    if (Settings.OVERRIDE_WINDOW_MENU) OverriddenWindowMenu.enable();
    if (Settings.OVERRIDE_ALT_TAB) OverriddenAltTab.enable();
    this._syncEdgeTiling();
    debug("embedded Tiling Shell engine enabled");
  }

  openLayoutEditor() {
    this._indicator?.openLayoutEditor();
  }

  refreshKeybindings() {
    this._keybindings?.refresh();
  }

  /**
   * Delegate Super+arrow movement on free workspaces from big-tiling/extension.js
   * when move-window-* shares the same accelerator as focus-*.
   */
  moveFocusedWindow(dir) {
    if (!this._enabled || !Settings.ENABLE_MOVE_KEYBINDINGS) return false;
    const keyDir = DIR_TO_KEYBINDING[dir];
    if (!keyDir) return false;
    this._onKeyboardMoveWin(global.display, keyDir, false);
    return true;
  }

  _createTilingManagers() {
    debug("building a tiling manager for each monitor");
    this._tilingManagers.forEach((tm) => tm.destroy());
    this._tilingManagers = getMonitors().map(
      (monitor) => new TilingManager(monitor, !this._fractionalScalingEnabled, {
        isNativeTiledWorkspace: this._isNativeTiledWorkspace
      })
    );
    this._tilingManagers.forEach((tm) => tm.enable());
  }

  _setupSignals() {
    if (!this._signals) return;
    this._signals.connect(global.display, "workareas-changed", () => {
      const allMonitors = getMonitors();
      if (this._tilingManagers.length !== allMonitors.length) {
        GlobalState.get().validate_selected_layouts();
        this._createTilingManagers();
      } else {
        this._tilingManagers.forEach((tm, index) => {
          tm.workArea = Main.layoutManager.getWorkAreaForMonitor(index);
        });
      }
    });
    this._signals.connect(
      new Gio.Settings({ schema: "org.gnome.mutter" }),
      "changed::experimental-features",
      (_mutterSettings) => {
        if (!_mutterSettings) return;
        const fractionalScalingEnabled = isFractionalScalingEnabled(_mutterSettings);
        if (this._fractionalScalingEnabled === fractionalScalingEnabled) return;
        this._fractionalScalingEnabled = fractionalScalingEnabled;
        this._createTilingManagers();
        if (this._indicator)
          this._indicator.enableScaling = !this._fractionalScalingEnabled;
        if (this._windowBorderManager) this._windowBorderManager.destroy();
        this._windowBorderManager = new WindowBorderManager(!this._fractionalScalingEnabled);
        this._windowBorderManager.enable();
      }
    );
    if (this._keybindings) {
      this._signals.connect(this._keybindings, "move-window", (_kb, dp, dir) => {
        this._onKeyboardMoveWin(dp, dir, false);
      });
      this._signals.connect(this._keybindings, "span-window", (_kb, dp, dir) => {
        this._onKeyboardMoveWin(dp, dir, true);
      });
      this._signals.connect(this._keybindings, "span-window-all-tiles", (_kb, dp) => {
        const win = dp.focus_window;
        if (!win) return;
        const manager = this._tilingManagers[win.get_monitor()];
        if (manager) manager.onSpanAllTiles(win);
      });
      this._signals.connect(this._keybindings, "untile-window", this._onKeyboardUntileWindow.bind(this));
      this._signals.connect(this._keybindings, "untile-all-windows", this._onKeyboardUntileAllWindows.bind(this));
      this._signals.connect(this._keybindings, "move-window-center", (_kb, dp) => {
        this._onKeyboardMoveWin(dp, KeyBindingsDirection.NODIRECTION, false);
      });
      this._signals.connect(this._keybindings, "focus-window", (_kb, dp, dir) => {
        this._onKeyboardFocusWin(dp, dir);
      });
      this._signals.connect(this._keybindings, "focus-window-direction", (_kb, dp, dir) => {
        this._onKeyboardFocusWinDirection(dp, dir);
      });
      this._signals.connect(this._keybindings, "highlight-current-window", (_kb, dp) => {
        const focusWindow = dp.get_focus_window();
        if (!focusWindow) return;
        getWindows(global.workspaceManager.get_active_workspace()).forEach((win) => {
          if (win !== focusWindow && win.can_minimize()) win.minimize();
        });
        Main.activateWindow(focusWindow, global.get_current_time());
      });
      this._signals.connect(this._keybindings, "cycle-layouts", (kb, _dp, currentAction, mask) => {
        const backwardAction = kb.cycleLayoutsBackwardAction;
        const switcher = new LayoutSwitcherPopup(
          kb.cycleLayoutsAction,
          backwardAction,
          !this._fractionalScalingEnabled
        );
        if (!switcher.show(currentAction === backwardAction, "", mask))
          switcher.destroy();
      });
    }
    // Edge tiling override is owned by big-tiling/extension.js.
    this._signals.connect(Settings, Settings.KEY_ACTIVE_SCREEN_EDGES, () => {
      this._syncEdgeTiling();
    });
    this._signals.connect(Settings, Settings.KEY_OVERRIDE_WINDOW_MENU, () => {
      if (Settings.OVERRIDE_WINDOW_MENU) OverriddenWindowMenu.enable();
      else OverriddenWindowMenu.disable();
    });
    this._signals.connect(OverriddenWindowMenu, "tile-clicked", (_src, tile, win) => {
      const manager = this._tilingManagers[win.get_monitor()];
      if (manager) manager.onTileFromWindowMenu(tile, win);
    });
    this._signals.connect(Settings, Settings.KEY_OVERRIDE_ALT_TAB, () => {
      if (Settings.OVERRIDE_ALT_TAB) OverriddenAltTab.enable();
      else OverriddenAltTab.disable();
    });
  }

  _onKeyboardMoveWin(display, direction, spanFlag) {
    const focusWindow = display.get_focus_window();
    if (
      !focusWindow ||
      !focusWindow.has_focus() ||
      (focusWindow.get_wm_class() && focusWindow.get_wm_class() === "gjs") ||
      focusWindow.is_fullscreen()
    )
      return;
    if (this._isNativeTiledWorkspace(focusWindow.get_workspace())) return;
    if ((focusWindow.maximizedHorizontally || focusWindow.maximizedVertically) && spanFlag)
      return;
    if ((focusWindow.maximizedHorizontally || focusWindow.maximizedVertically) && direction === KeyBindingsDirection.DOWN) {
      unmaximizeWindow(focusWindow);
      return;
    }
    const monitorTilingManager = this._tilingManagers[focusWindow.get_monitor()];
    if (!monitorTilingManager) return;
    if (Settings.ENABLE_AUTO_TILING && (focusWindow.maximizedHorizontally || focusWindow.maximizedVertically)) {
      unmaximizeWindow(focusWindow);
      return;
    }
    let displayDirection = Meta.DisplayDirection.DOWN;
    switch (direction) {
      case KeyBindingsDirection.LEFT:
        displayDirection = Meta.DisplayDirection.LEFT;
        break;
      case KeyBindingsDirection.RIGHT:
        displayDirection = Meta.DisplayDirection.RIGHT;
        break;
      case KeyBindingsDirection.UP:
        displayDirection = Meta.DisplayDirection.UP;
        break;
    }
    const neighborMonitorIndex = display.get_monitor_neighbor_index(
      focusWindow.get_monitor(),
      displayDirection
    );
    const success = monitorTilingManager.onKeyboardMoveWindow(
      focusWindow,
      direction,
      false,
      spanFlag,
      neighborMonitorIndex === -1
    );
    if (success || direction === KeyBindingsDirection.NODIRECTION || neighborMonitorIndex === -1)
      return;
    if ((focusWindow.maximizedHorizontally || focusWindow.maximizedVertically) && direction === KeyBindingsDirection.UP) {
      Main.wm.skipNextEffect(focusWindow.get_compositor_private());
      unmaximizeWindow(focusWindow);
      focusWindow.assignedTile = void 0;
    }
    const neighborTilingManager = this._tilingManagers[neighborMonitorIndex];
    if (!neighborTilingManager) return;
    neighborTilingManager.onKeyboardMoveWindow(
      focusWindow,
      direction,
      true,
      spanFlag,
      false
    );
  }

  _onKeyboardFocusWinDirection(display, direction) {
    const focusWindow = display.get_focus_window();
    if (
      !focusWindow ||
      !focusWindow.has_focus() ||
      (focusWindow.get_wm_class() && focusWindow.get_wm_class() === "gjs")
    )
      return;
    let bestWindow;
    let bestWindowDistance = -1;
    const focusWindowRect = focusWindow.get_frame_rect();
    const focusWindowCenter = {
      x: focusWindowRect.x + focusWindowRect.width / 2,
      y: focusWindowRect.y + focusWindowRect.height / 2
    };
    const windowList = filterUnfocusableWindows(
      focusWindow.get_workspace().list_windows()
    );
    const onlyTiledWindows = Settings.ENABLE_DIRECTIONAL_FOCUS_TILED_ONLY;
    windowList.filter((win) => {
      if (win === focusWindow || win.minimized) return false;
      if (onlyTiledWindows && win.assignedTile === void 0) return false;
      const winRect = win.get_frame_rect();
      switch (direction) {
        case KeyBindingsDirection.RIGHT:
          return winRect.x > focusWindowRect.x;
        case KeyBindingsDirection.LEFT:
          return winRect.x < focusWindowRect.x;
        case KeyBindingsDirection.UP:
          return winRect.y < focusWindowRect.y;
        case KeyBindingsDirection.DOWN:
          return winRect.y > focusWindowRect.y;
      }
      return false;
    }).forEach((win) => {
      const winRect = win.get_frame_rect();
      const winCenter = {
        x: winRect.x + winRect.width / 2,
        y: winRect.y + winRect.height / 2
      };
      const euclideanDistance = squaredEuclideanDistance(winCenter, focusWindowCenter);
      if (
        !bestWindow ||
        euclideanDistance < bestWindowDistance ||
        (euclideanDistance === bestWindowDistance && bestWindow.get_frame_rect().y > winRect.y)
      ) {
        bestWindow = win;
        bestWindowDistance = euclideanDistance;
      }
    });
    if (!bestWindow) return;
    bestWindow.activate(global.get_current_time());
  }

  _onKeyboardFocusWin(display, direction) {
    const focusWindow = display.get_focus_window();
    if (
      !focusWindow ||
      !focusWindow.has_focus() ||
      (focusWindow.get_wm_class() && focusWindow.get_wm_class() === "gjs")
    )
      return;
    const windowList = filterUnfocusableWindows(
      focusWindow.get_workspace().list_windows()
    );
    if (windowList.length === 0) return;
    const focusParent = focusWindow.get_transient_for() || focusWindow;
    const focusedIdx = windowList.findIndex((win) => win === focusParent);
    let nextIndex = -1;
    switch (direction) {
      case FocusSwitchDirection.PREV:
        if (focusedIdx <= 0 && Settings.WRAPAROUND_FOCUS) {
          windowList[windowList.length - 1].activate(global.get_current_time());
        } else if (focusedIdx > 0) {
          windowList[focusedIdx - 1].activate(global.get_current_time());
        }
        break;
      case FocusSwitchDirection.NEXT:
        nextIndex = (focusedIdx + 1) % windowList.length;
        if (nextIndex > 0 || Settings.WRAPAROUND_FOCUS)
          windowList[nextIndex].activate(global.get_current_time());
        break;
    }
  }

  _onKeyboardUntileWindow(_kb, display) {
    const focusWindow = display.get_focus_window();
    if (
      !focusWindow ||
      !focusWindow.has_focus() ||
      focusWindow.windowType !== Meta.WindowType.NORMAL ||
      (focusWindow.get_wm_class() && focusWindow.get_wm_class() === "gjs")
    )
      return;
    if (focusWindow.maximizedHorizontally || focusWindow.maximizedVertically)
      unmaximizeWindow(focusWindow);
    const monitorTilingManager = this._tilingManagers[focusWindow.get_monitor()];
    if (!monitorTilingManager) return;
    monitorTilingManager.onUntileWindow(focusWindow, true);
  }

  _onKeyboardUntileAllWindows() {
    getWindows().forEach((extWin) => {
      if (extWin && !extWin.minimized && extWin.assignedTile) {
        if (extWin.windowType !== Meta.WindowType.NORMAL || (extWin.get_wm_class() && extWin.get_wm_class() === "gjs"))
          return;
        if (extWin.maximizedHorizontally || extWin.maximizedVertically)
          unmaximizeWindow(extWin);
        const monitorTilingManager = this._tilingManagers[extWin.get_monitor()];
        if (!monitorTilingManager) return;
        monitorTilingManager.onUntileWindow(extWin, true);
      }
    });
  }

  disable() {
    if (!this._enabled) return;
    this._enabled = false;
    this._signals?.disconnect();
    this._signals = null;
    this._tilingManagers.forEach((tm) => tm.destroy());
    this._tilingManagers = [];
    this._keybindings?.destroy();
    this._keybindings = null;
    this._indicator?.destroy();
    this._indicator = null;
    this._resizingManager?.destroy();
    this._resizingManager = null;
    this._windowBorderManager?.destroy();
    this._windowBorderManager = null;
    this._raiseTogetherManager?.destroy();
    this._raiseTogetherManager = null;
    this._dbus?.disable();
    this._dbus = null;
    this._fractionalScalingEnabled = false;
    OverriddenWindowMenu.destroy();
    OverriddenAltTab.destroy();
    SettingsOverride.destroy();
    GlobalState.destroy();
    Settings.destroy();
    TilingShellWindowManager.destroy();
    this._syncEdgeTiling();
    debug("embedded Tiling Shell engine disabled");
  }
}

export default TilingShellEngine;
