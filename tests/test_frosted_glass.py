"""Static contract tests for the bundled Frosted Glass extension."""

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / "usr/share/gnome-shell/extensions/frosted-glass@communitybig.org"
SCHEMA = EXTENSION / "schemas/org.communitybig.frosted-glass.gschema.xml"


def test_metadata_supports_overview_on_gnome_50_and_full_backend_on_51():
    metadata = json.loads((EXTENSION / "metadata.json").read_text())

    assert metadata["uuid"] == "frosted-glass@communitybig.org"
    assert metadata["settings-schema"] == "org.communitybig.frosted-glass"
    assert metadata["shell-version"] == ["50", "51"]

    extension = (EXTENSION / "extension.js").read_text()
    assert "FULL_BACKEND_MINIMUM_SHELL_MAJOR = 51" in extension
    assert "if (FULL_BACKEND_AVAILABLE)" in extension
    assert "import('./shellSurfaces.js')" in extension
    assert "windowController" not in extension
    assert "import {ShellSurfaces}" not in extension
    assert "import {WindowController}" not in extension


def test_window_blur_never_forces_client_transparency():
    extension = (EXTENSION / "extension.js").read_text()
    controls = (ROOT / "usr/share/big-gnome-center/ui/frosted_glass.py").read_text()

    assert not (EXTENSION / "windowController.js").exists()
    assert not (EXTENSION / "blurSurface.js").exists()
    assert "get_window_actors" not in extension
    assert "set_opacity" not in extension
    assert "ext-background-effect-v1" in controls
    assert "GTK, Qt and other application windows" not in controls
    for key in ("application-exclusions", "maximized-behavior", "fullscreen-behavior"):
        assert key not in controls
        assert key not in extension


def test_bundled_layout_extensions_accept_gnome_51():
    base = ROOT / "usr/share/gnome-shell/extensions"
    for uuid in [
        "layout-switcher-helper@communitybig.org",
        "community-menu@communitybig.org",
    ]:
        metadata = json.loads((base / uuid / "metadata.json").read_text())
        assert "51" in metadata["shell-version"]


def test_schema_uses_layout_independent_path():
    schema = ET.parse(SCHEMA).getroot().find("schema")

    assert schema is not None
    assert schema.attrib["id"] == "org.communitybig.frosted-glass"
    assert schema.attrib["path"] == "/org/communitybig/frosted-glass/"


def test_schema_covers_requested_surfaces_and_rules():
    schema = ET.parse(SCHEMA).getroot().find("schema")
    keys = {node.attrib["name"] for node in schema.findall("key")}

    assert {
        "enabled",
        "windows-enabled",
        "panel-enabled",
        "dock-enabled",
        "layout-menus-enabled",
        "quick-settings-enabled",
        "calendar-enabled",
        "system-dialogs-enabled",
        "overview-enabled",
        "blur-strength",
        "glass-opacity",
        "use-accent-color",
        "blur-mode",
        "application-exclusions",
        "maximized-behavior",
        "fullscreen-behavior",
        "power-save-behavior",
    } <= keys


def test_overview_material_defaults_and_range():
    schema = ET.parse(SCHEMA).getroot().find("schema")
    keys = {node.attrib["name"]: node for node in schema.findall("key")}

    assert keys["blur-strength"].findtext("default") == "63"
    assert keys["glass-opacity"].findtext("default") == "30"
    assert keys["glass-opacity"].find("range").attrib == {"min": "0", "max": "100"}
    assert keys["use-accent-color"].findtext("default") == "false"


def test_automatic_mode_uses_live_background_blur():
    extension = (EXTENSION / "extension.js").read_text()

    assert "requestedMode === 'automatic' ? 'dynamic'" in extension
    assert "savingPower && powerBehavior === 'static'" in extension
    # The power saving choices are dynamic ("keep"), static and none.
    assert "savingPower && powerBehavior === 'keep'" in extension
    controls = (ROOT / "usr/share/big-gnome-center/ui/frosted_glass.py").read_text()
    assert '[tr("Dynamic"), tr("Static"), tr("None")]' in controls
    assert "MATERIAL_OPACITY_EXPONENT = 1.8" in extension
    assert "Math.pow(opacityPercent / 100, MATERIAL_OPACITY_EXPONENT)" in extension


def test_extension_does_not_depend_on_blur_my_shell_runtime():
    javascript = "\n".join(path.read_text() for path in EXTENSION.glob("*.js"))

    assert "blur-my-shell@aunetx" not in javascript
    assert "global.blur_my_shell" not in javascript


def test_package_and_layouts_do_not_depend_on_blur_my_shell():
    assert "gnome-shell-extension-blur-my-shell" not in (ROOT / "pkgbuild/PKGBUILD").read_text()
    for layout in (ROOT / "usr/share/big-gnome-center/layouts").glob("*.txt"):
        assert "blur-my-shell@aunetx" not in layout.read_text()


def test_corner_shader_and_overview_are_project_owned():
    assert (EXTENSION / "roundedCorners.js").is_file()
    assert (EXTENSION / "roundedCorners.glsl").is_file()
    assert (EXTENSION / "overviewController.js").is_file()
    assert (EXTENSION / "shellBlurSurface.js").is_file()
    surface = (EXTENSION / "shellBlurSurface.js").read_text()
    assert "attachBlurRepaint" not in surface
    assert "_paintSignal" not in surface


def test_window_backend_is_version_gated_without_erasing_preferences():
    extension = (EXTENSION / "extension.js").read_text()
    controls = (ROOT / "usr/share/big-gnome-center/ui/frosted_glass.py").read_text()

    assert "windowsEnabled: FULL_BACKEND_AVAILABLE &&" in extension
    assert "WINDOW_BLUR_AVAILABLE" not in controls
    assert 'self._settings.set_boolean("windows-enabled", False)' not in controls
    settings_start = controls.index("self._settings = Gio.Settings.new")
    overview_branch = controls.index("if overview_only:", settings_start)
    assert overview_branch < controls.index("self.append(self._build_targets_group())")


def test_layout_switcher_exposes_frosted_glass_controls():
    effects = (ROOT / "usr/share/big-gnome-center/ui/page_effects.py").read_text()
    controls = (ROOT / "usr/share/big-gnome-center/ui/frosted_glass.py").read_text()

    assert "FrostedGlassControls(self._pool, self._toast)" in effects
    assert "if is_frosted_glass_supported():" in effects
    assert "shell_version[0] >= MINIMUM_SHELL_MAJOR" in controls
    assert "FULL_BACKEND_MINIMUM_SHELL_MAJOR = 51" in controls
    assert "_build_overview_main_group" in controls
    assert 'self._settings.set_boolean("overview-enabled", True)' in controls
    assert "if enabled and self._overview_only:" in controls
    assert "_repair_enabled_runtime" in controls
    assert "_queue_runtime_activation" in controls
    assert "ShellReloader.get_extension_state" in controls
    assert "ExtMgr._set_enabled_gsettings" in controls
    assert "ShellReloader.enable_extension_dbus" in controls
    assert 'get_boolean("enabled") and not ExtMgr.is_enabled' not in controls
    assert 'if _schema_has_key("use-accent-color"):' in controls
    for setting in [
        "panel-enabled",
        "dock-enabled",
        "layout-menus-enabled",
        "quick-settings-enabled",
        "calendar-enabled",
        "system-dialogs-enabled",
        "overview-enabled",
        "blur-strength",
        "glass-opacity",
        "use-accent-color",
        "blur-mode",
        "power-save-behavior",
    ]:
        assert setting in controls


def test_controls_restore_material_defaults_only():
    import ast

    controls = (ROOT / "usr/share/big-gnome-center/ui/frosted_glass.py").read_text()
    tree = ast.parse(controls)
    keys = next(
        ast.literal_eval(node.value)
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(getattr(target, "id", "") == "_MATERIAL_KEYS" for target in node.targets)
    )
    assert set(keys) == {
        "blur-mode",
        "blur-strength",
        "glass-opacity",
        "use-accent-color",
        "power-save-behavior",
    }
    # Both the full and the overview-only page offer the restore row.
    assert controls.count("self.append(self._build_restore_group())") == 2
    assert "self._settings.reset(key)" in controls
    # Rows that are not bound to GSettings follow external changes.
    assert controls.count('self._settings.connect(f"changed::{key}", sync)') == 2


def test_controls_persist_missing_extension_before_live_activation():
    from ui.frosted_glass import FrostedGlassControls

    controls = Mock()
    controls._wait_extension_live.return_value = True
    with (
        patch("ui.frosted_glass.ExtMgr.is_enabled", return_value=False),
        patch(
            "ui.frosted_glass.ExtMgr._set_enabled_gsettings",
            return_value=(True, "persisted"),
        ) as persist,
        patch("ui.frosted_glass.ShellReloader.enable_extension_dbus") as enable,
    ):
        result = FrostedGlassControls._ensure_extension_live(controls)

    assert result == (True, "persisted")
    persist.assert_called_once_with("frosted-glass@communitybig.org", True)
    enable.assert_not_called()


def test_controls_repair_persisted_but_inactive_extension():
    from ui.frosted_glass import FrostedGlassControls

    controls = Mock()
    controls._wait_extension_live.return_value = True
    with (
        patch("ui.frosted_glass.ExtMgr.is_enabled", return_value=True),
        patch("ui.frosted_glass.ShellReloader.get_extension_state", return_value=2),
        patch(
            "ui.frosted_glass.ShellReloader.enable_extension_dbus",
            return_value=(True, "enabled"),
        ) as enable,
    ):
        result = FrostedGlassControls._ensure_extension_live(controls)

    assert result == (True, "enabled")
    enable.assert_called_once_with("frosted-glass@communitybig.org", True)


def test_gnome50_master_reenables_overview_target():
    from ui.frosted_glass import FrostedGlassControls

    controls = Mock()
    controls._overview_only = True
    row = Mock()
    row.get_active.return_value = True

    FrostedGlassControls._on_master_changed(controls, row, None)

    controls._settings.set_boolean.assert_any_call("enabled", True)
    controls._settings.set_boolean.assert_any_call("overview-enabled", True)
    controls._queue_runtime_activation.assert_called_once_with(show_toast=True)


def test_background_runtime_repair_preserves_enabled_preference_on_failure():
    from ui.frosted_glass import FrostedGlassControls

    controls = Mock()
    controls._settings.get_boolean.return_value = True

    result = FrostedGlassControls._finish_runtime_activation(
        controls, False, "offline", show_toast=False
    )

    assert result == 0
    assert controls._activation_pending is False
    controls._disable_setting.assert_not_called()
    controls._toast.assert_not_called()


def test_dock_material_overrides_and_restores_inline_background():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "DOCK_TRANSPARENT_STYLE" in surface
    assert "actor.get_style?.()" in surface
    assert "actor.set_style(record.original)" in surface
    assert "this._effect.brightness = config.brightness" in surface
    assert "232, 234, 240" not in surface


def test_dash_to_panel_material_overrides_and_restores_inline_background():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()
    discovery = (EXTENSION / "shellSurfaces.js").read_text()

    assert "DASH_TO_PANEL_TRANSPARENT_STYLE" in surface
    assert "DASH_TO_PANEL_CONTENT_TRANSPARENT_STYLE" in surface
    assert "'background-gradient-start: transparent'" in surface
    assert "'background-gradient-end: transparent'" in surface
    assert "this._kind === 'dash-to-panel'" in surface
    assert "actor.set_style(record.original)" in surface
    assert "this._applyTransparentStyle(this._panelContent," in surface
    assert "this.actor?.panel ?? null" in surface
    assert "this._panelContent, 'style-changed'" in surface
    assert "targets.set(panelInfo, 'dash-to-panel')" in discovery
    assert "!managedPanels.has(Main.panel)" in discovery


def test_dock_blur_tracks_dash_to_dock_slide_clip():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "findDockSlider" in surface
    assert "typeof current.slideX === 'number'" in surface
    assert "'notify::slide-x'" in surface
    assert "_visibleClip" in surface
    assert "current.clip_to_allocation" in surface
    assert "this._overlay.set_clip(" in surface
    assert "this.actor.get_paint_opacity?.()" in surface


def test_popup_masks_use_theme_corner_radius():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "'quick-settings': 36" in discovery
    assert "'date-menu': 28" in discovery
    assert "'notification-banner': 16" in discovery
    assert "themeCornerRadius: THEME_RADIUS_KINDS.has(kind)" in discovery
    assert "get_border_radius(St.Corner.TOPLEFT)" in surface
    assert "Number.isFinite(radius)" in surface


def test_shell_surfaces_preserve_theme_corner_geometry():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    for kind in [
        "'panel'",
        "'dash-to-panel'",
        "'dash-to-dock'",
        "'quick-settings'",
        "'date-menu'",
        "'notification-banner'",
    ]:
        assert kind in discovery.split("THEME_RADIUS_KINDS", 1)[1].split("]);", 1)[0]
    assert "themeCornerRadius: THEME_RADIUS_KINDS.has(kind)" in discovery
    assert "radius / Math.max(1, scale)" in surface
    assert "Number.isFinite(radius)" in surface


def test_dock_material_discovers_the_runtime_dock_background():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()

    assert "name === 'dashtodockContainer'" in discovery
    assert "styleClasses(child).has('dash-background')" in discovery
    assert "targets.set(background, 'dash-to-dock')" in discovery
    assert "global.layoutSwitcherRuntime?.dockActor" not in discovery


def test_minimal_panel_material_preserves_square_borderless_geometry():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "const MINIMAL_PANEL_CLASS = 'layout-switcher-minimal-panel'" in surface
    assert "this.actor?.has_style_class_name?.(MINIMAL_PANEL_CLASS)" in surface
    assert "if (this._isBorderlessSurface())" in surface
    assert "borderless ? 'border: none; '" in surface
    assert "const cornerMaskChanged" in surface


def test_g_unity_panel_and_dock_are_borderless_material_surfaces():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "const GUNITY_PANEL_CLASS = 'layout-switcher-g-unity-panel'" in surface
    assert "const GUNITY_DOCK_CLASS = 'layout-switcher-g-unity-dock'" in surface
    assert "this.actor?.has_style_class_name?.(GUNITY_PANEL_CLASS)" in surface
    assert "this.actor?.has_style_class_name?.(GUNITY_DOCK_CLASS)" in surface
    assert "findStyledAncestor(this.actor, GUNITY_DOCK_CLASS)" in surface
    assert "PANEL_TRANSPARENT_STYLE" in surface
    assert "'border-width: 0px'" in surface


def test_quick_settings_neutralizes_content_and_pointer_borders():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "QUICK_SETTINGS_TRANSPARENT_STYLE" in surface
    assert "QUICK_SETTINGS_POINTER_STYLE" in surface
    assert "findStyledAncestor(this.actor, 'popup-menu-boxpointer')" in surface
    assert "-arrow-border-width: 0px" in surface
    assert "this._pointerBorder.hide()" in surface
    assert "border.actor.visible = border.original" in surface
    assert "this._applyTransparentStyle(this._boxPointer, QUICK_SETTINGS_POINTER_STYLE)" in surface
    assert "box-shadow: 0 8px 24px" not in stylesheet


def test_quick_settings_submenus_share_the_parent_blur():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "QUICK_SUBMENU_CLASS = 'frosted-glass-quick-submenu'" in discovery
    assert "styleClasses(candidate).has('quick-toggle-menu')" in discovery
    assert "this._syncQuickSubmenus(quickSubmenus, config.lightMode)" in discovery
    assert "this._syncQuickSubmenus(new Set(), false)" in discovery
    assert ".frosted-glass-quick-submenu" in stylesheet
    assert "background-color: rgba(30, 31, 38, 0.42) !important" in stylesheet
    assert "box-shadow: none !important" in stylesheet


def test_calendar_and_notifications_are_an_independent_surface():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    extension = (EXTENSION / "extension.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "config.calendarEnabled" in discovery
    assert "panel?.statusArea?.dateMenu" in discovery
    assert "dateMenu.menu.box" in discovery
    assert "targets.set(content, 'date-menu')" in discovery
    assert "Main.messageTray?._bannerBin" in discovery
    assert "Main.messageTray?._banner" in discovery
    assert "targets.set(banner, 'notification-banner')" in discovery
    assert "bannerBin.connect(signal, () => this._queueBannerRefresh())" in discovery
    assert ".frosted-glass-shell-surface.notification-banner" in stylesheet
    assert ".message:second-in-stack" in stylesheet
    assert ".message:lower-in-stack" in stylesheet
    assert "background-color: #1e1f26 !important" in stylesheet
    assert "get_boolean('calendar-enabled')" in extension
    assert "POINTER_KINDS.has(this._kind)" in (EXTENSION / "shellBlurSurface.js").read_text()


def test_system_dialogs_are_an_independent_surface():
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    extension = (EXTENSION / "extension.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "config.systemDialogsEnabled" in discovery
    assert "Main.layoutManager.modalDialogGroup" in discovery
    assert "styleClasses(candidate).has('modal-dialog')" in discovery
    assert "targets.set(dialog, 'system-dialog')" in discovery
    assert "modalGroup.connect('child-added'" in discovery
    assert "this._queueRefresh()" in discovery
    assert "get_boolean('system-dialogs-enabled')" in extension
    assert ".frosted-glass-shell-surface.modal-dialog .modal-dialog-button" in stylesheet
    assert "box-shadow: none !important" in stylesheet


def test_glass_controls_avoid_per_actor_shadow_effects():
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert ".frosted-glass-shell-surface.quick-settings .quick-toggle" in stylesheet
    assert ".frosted-glass-shell-surface.datemenu-popover .calendar-day" in stylesheet
    assert ".frosted-glass-shell-surface.datemenu-popover .events-button" in stylesheet
    assert "background-color: rgba(30, 31, 38, 0.42)" in stylesheet
    assert "border: 1px solid rgba(255, 255, 255, 0.05) !important" in stylesheet
    assert "box-shadow: 0 2px 6px" not in stylesheet
    assert "box-shadow: 0 1px 4px" not in stylesheet


def test_glass_controls_follow_shell_accent_color():
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "rgba(53, 132, 228" not in stylesheet
    assert "st-transparentize(-st-accent-color, 0.30)" in stylesheet
    assert "st-transparentize(-st-accent-color, 0.28)" in stylesheet
    assert "st-transparentize(-st-accent-fg-color, 0.88)" in stylesheet


def test_glass_material_tracks_light_and_dark_color_scheme():
    extension = (EXTENSION / "extension.js").read_text()
    surface = (EXTENSION / "shellBlurSurface.js").read_text()
    discovery = (EXTENSION / "shellSurfaces.js").read_text()
    overview = (EXTENSION / "overviewController.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "schema_id: 'org.gnome.desktop.interface'" in extension
    assert "'changed::color-scheme'" in extension
    assert (
        "const appLightMode = this._interfaceSettings.get_string('color-scheme') !==" in extension
    )
    assert "LIGHT_SHELL_MENU_LAYOUTS = new Set([1, 4])" in extension
    assert "Main.extensionManager.lookup(COMMUNITY_MENU_UUID)?.state" in extension
    assert "lightMode = appLightMode && communityMenuActive" in extension
    assert "brightness: lightMode ? 1.0 : 0.9" in extension
    assert "tintOpacity: materialOpacity" in extension
    assert "this._settings.settings_schema.has_key('use-accent-color')" in extension
    assert "this._settings.get_boolean('use-accent-color')" in extension
    assert "const LIGHT_STYLE_CLASS = 'frosted-glass-light'" in surface
    assert "config.lightMode ? '247, 248, 252'" in surface
    assert "materialColor(config, config.tintOpacity)" not in overview
    assert "record.tint" not in overview
    assert "this._syncQuickSubmenus(quickSubmenus, config.lightMode)" in discovery
    assert "lightMode: config.appLightMode" in discovery
    assert "brightness: config.appLightMode ? 1.0 : 0.9" in discovery
    assert ".quick-settings.frosted-glass-light" in stylesheet
    assert ".datemenu-popover.frosted-glass-light" in stylesheet
    assert ".modal-dialog.frosted-glass-light" in stylesheet
    assert ".frosted-glass-quick-submenu.frosted-glass-light" in stylesheet
    assert ".frosted-glass-overview.frosted-glass-light" in stylesheet
    assert "background-color: rgba(255, 255, 255, 0.48)" in stylesheet
    assert "border-color: rgba(0, 0, 0, 0.18)" in stylesheet
    assert (
        stylesheet.count("background-color: st-transparentize(-st-accent-color, 0.30) !important")
        >= 2
    )


def test_rounded_mask_matches_mutter_pixel_coverage():
    shader = (EXTENSION / "roundedCorners.glsl").read_text()
    effect = (EXTENSION / "roundedCorners.js").read_text()

    assert "circle_bounds" in shader
    assert "clip_radius + 0.5" in shader
    assert "center_left + 2.0" in shader
    assert "center_right - 1.0" in shader
    assert "width + 3 - 1e-6" in effect
    assert "height + 3 - 1e-6" in effect
    assert "notify::scale-factor" in effect
    assert "uniform sampler2D tex" in shader
    assert "texture2D(tex, uv)" in shader
    assert "color.a * coverage" in shader
    assert "snippet.set_replace(body)" in effect


def test_shell_material_uses_one_outer_corner_mask():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "config.lightMode ? '247, 248, 252' : '24, 25, 31'" in surface
    assert "'rgba(0, 0, 0, 0.18)'" in surface
    assert "'rgba(255, 255, 255, 0.07)'" in surface
    assert "border-radius: ${this._cornerRadius}px" in surface
    assert "this._overlay.add_effect_with_name(" in surface


def test_shell_material_waits_for_a_mapped_allocated_target():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    assert "this._lastConfig = config" in surface
    assert "if (!this._isReady())" in surface
    assert "if (!this.actor?.mapped)" in surface
    assert ".every(Number.isFinite)" in surface
    constructor = surface.split("constructor(actor, options)", 1)[1].split("update(config)", 1)[0]
    assert "_applyTargetStyle()" not in constructor


def test_overview_folder_tiles_reuse_the_blurred_backdrop():
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert ".frosted-glass-overview .overview-tile.app-folder" in stylesheet
    assert "background-color: rgba(24, 25, 31, 0.28) !important" in stylesheet


def test_overview_controls_reuse_the_blurred_backdrop():
    controller = (EXTENSION / "overviewController.js").read_text()
    material = (EXTENSION / "overviewMaterial.js").read_text()
    stylesheet = (EXTENSION / "stylesheet.css").read_text()

    assert "new OverviewMaterialStylesheet()" in controller
    assert "record.tint" not in controller
    assert "materialColor(config, config.tintOpacity)" not in controller
    assert "config.materialOpacity" in material
    assert "config.useAccentColor" in material
    assert "st-transparentize(-st-accent-color" in material
    assert "rgba(${neutral.join(', ')}, ${alpha.toFixed(3)})" in material
    assert ".search-section-content" in material
    assert ".overview-tile.app-folder" in material
    assert ".app-folder-dialog" in material
    assert ".app-folder-dialog .folder-name-entry" in material
    assert "#dash .overview-tile" in material
    assert "#dash .show-apps" in material
    assert ".grid-search-result:focus" in material
    assert "load_stylesheet" in material
    assert "unload_stylesheet" in material
    assert "UPDATE_DELAY_MS = 120" in material
    assert "GLib.timeout_add" in material
    assert "GLib.source_remove(this._updateId)" in material
    assert ".frosted-glass-overview .search-entry" in stylesheet
    assert ".frosted-glass-overview .workspace-thumbnail" in stylesheet
    assert ".frosted-glass-overview .search-section-content" in stylesheet
    assert ".frosted-glass-overview .overview-tile:focus" in stylesheet
    assert ".frosted-glass-overview .overview-tile:checked" in stylesheet
    assert ".frosted-glass-overview .grid-search-result:focus" in stylesheet
    assert "background-color: rgba(24, 25, 31, 0.28) !important" in stylesheet
    assert "background-color: rgba(200, 200, 200, 0.20) !important" in stylesheet
    assert "border-color: transparent !important" in stylesheet
    assert "box-shadow: none !important" in stylesheet


def test_overview_material_unloads_from_the_current_shell_theme():
    material = (EXTENSION / "overviewMaterial.js").read_text()
    unload = material.split("_unload() {", 1)[1].split("\n    }", 1)[0]

    assert "St.ThemeContext.get_for_stage(global.stage).get_theme()" in unload
    assert "theme?.unload_stylesheet(this._file)" in unload
    assert "this._theme?.unload_stylesheet" not in unload


def test_overview_does_not_call_private_app_grid_loading_methods():
    controller = (EXTENSION / "overviewController.js").read_text()

    assert "_scheduleAppGridWarmup" not in controller
    assert "_redisplay" not in controller


def test_dynamic_blur_texture_is_replaced_by_outer_corner_mask():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()
    effect = (EXTENSION / "roundedCorners.js").read_text()

    assert "this._overlay.add_effect_with_name(EFFECT_NAME" in surface
    assert "this._overlay === overlay" in surface
    assert "this._overlay.add_effect_with_name(\n                CORNER_EFFECT_NAME" in surface
    assert "snippet.set_replace(body)" in effect


def test_live_blur_needs_rounded_library():
    extension = (EXTENSION / "extension.js").read_text()
    backend = (EXTENSION / "roundedBackend.js").read_text()
    pkgbuild = (ROOT / "pkgbuild/PKGBUILD").read_text()

    guard = "if (mode === 'dynamic' && !this._liveBlurIsStable)"
    assert extension.index("powerBehavior === 'keep'") < extension.index(guard)
    # Window blur is Mutter's own and keeps working without the library.
    assert extension.index("const liveWindows = mode === 'dynamic';") < extension.index(guard)
    assert "this._stopRoundedRetry?.();" in extension
    assert "export function retryRoundedBackend(onLoaded)" in backend
    assert "'gnome-rounded-blur>=26.11.28'" in pkgbuild


def test_dynamic_blur_uses_integrated_native_corner_mask():
    surface = (EXTENSION / "shellBlurSurface.js").read_text()

    backend = (EXTENSION / "roundedBackend.js").read_text()
    assert "import Blur from 'gi://Blur';" not in surface
    assert "createBackgroundEffect()" in surface
    assert "'corner_radius' in this._effect" in surface
    assert "LD_BIND_NOW" in backend
    assert "process.wait_check_async" in backend
    assert backend.index("process.wait_check_async") < backend.index("await import('gi://Blur')")
    assert "new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND})" in backend
    assert "this._effect.corner_radius = this._cornerRadius * scale" in surface
    assert "mode === 'static' && this._cornerRadius > 0" in surface


def test_package_builds_the_bigstyle_gtk4_module_at_bigstyles_path():
    pkgbuild = (ROOT / "pkgbuild/PKGBUILD").read_text()
    module = ROOT / "bigstyle-gtk4-module"
    makefile = (module / "Makefile").read_text()
    # One copy only: a second module would request the effect twice and end
    # every GTK program, so the package must replace, never sit beside, BigStyle.
    assert "/gtk-4.0/4.0.0/immodules/libbigstyle-gtk4.so" in makefile
    assert "'bigstyle'" in pkgbuild.split("conflicts=(", 1)[1].split(")", 1)[0]
    assert "arch=('x86_64')" in pkgbuild
    assert 'make -C "${pkgsrc}/bigstyle-gtk4-module"' in pkgbuild
    assert 'install DESTDIR="${pkgdir}"' in pkgbuild
    for name in ("bigstyle-gtk4.c", "background-effect.c", "window-frame.c"):
        assert (module / "src" / name).is_file()
