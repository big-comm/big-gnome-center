# SPDX-License-Identifier: MIT
"""Community panel and dock controls."""

import logging

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gtk

from constants import tr
from extension_manager import ExtMgr
from panel_dock_settings import (
    COMMUNITY_DOCK_UUID,
    COMMUNITY_PANEL_UUID,
    DOCK_LENGTH_RANGE,
    DOCK_MAGNIFICATION_RANGE,
    DOCK_PADDING_RANGE,
    DOCK_POSITIONS,
    DOCK_SIZE_RANGE,
    PANEL_HEIGHT_RANGE,
    PanelDockSettings,
)
from settings_store import Settings

VISIBILITY_VALUES = ("always-visible", "always-hidden", "intelligent")
VISIBILITY_LABELS = (
    tr("Always visible"),
    tr("Always hidden (show at edge)"),
    tr("Intelligent hiding"),
)
INDICATOR_STYLES = (
    ("dot", tr("Dot")),
    ("hybrid", tr("Hybrid line")),
    ("desk-ux", tr("Desk UX line")),
)
DOCK_HOVER_EFFECTS = (
    ("default", tr("Standard")),
    ("lift", tr("Gentle lift")),
    ("magnify", tr("Magnification")),
)
RUNTIME_UUID = "layout-switcher-runtime@communitybig.org"
RUNTIME_DOCK_LAYOUTS = frozenset(("BigGnome", "G-Unity"))
RUNTIME_TASKBAR_LAYOUTS = frozenset(("Hybrid", "Desk UX", "Classic"))


class PanelDockPage(Gtk.Box):
    """Configure the active Community Dock and native panel."""

    def __init__(self, pool, toast_cb) -> None:
        super().__init__(orientation=Gtk.Orientation.VERTICAL)
        self._toast = toast_cb
        self._syncing = False
        self._settings = None
        self._indicator_buttons = {}
        self._hover_buttons = {}
        self._menu_side_buttons = {}
        self._build()
        self.refresh()

    def _build(self) -> None:
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        scroll.set_vexpand(True)

        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=22)
        content.set_margin_start(22)
        content.set_margin_end(22)
        content.set_margin_top(8)
        content.set_margin_bottom(22)

        self._dock_group = Adw.PreferencesGroup(
            title=tr("Dock"),
            description=tr("Configure the Community Dock appearance and visibility."),
        )
        self._dock_positions = ()
        self._dock_position = Adw.ComboRow(title=tr("Dock position"))
        self._dock_position.connect("notify::selected", self._on_dock_position_changed)
        self._dock_group.add(self._dock_position)
        (
            self._dock_opacity,
            self._dock_opacity_scale,
            self._dock_opacity_label,
        ) = self._opacity_row(tr("Dock transparency"), self._on_dock_opacity_changed)
        self._dock_group.add(self._dock_opacity)
        (
            self._dock_size,
            self._dock_size_scale,
            self._dock_size_label,
        ) = self._size_row(
            tr("Dock icon size"),
            DOCK_SIZE_RANGE,
            self._on_dock_size_changed,
        )
        self._dock_group.add(self._dock_size)
        (
            self._dock_padding,
            self._dock_padding_scale,
            self._dock_padding_label,
        ) = self._size_row(
            tr("Dock bar thickness"),
            DOCK_PADDING_RANGE,
            self._on_dock_padding_changed,
            min_label=tr("Compact"),
            max_label=tr("Spacious"),
        )
        self._dock_group.add(self._dock_padding)
        (
            self._dock_length,
            self._dock_length_scale,
            self._dock_length_label,
        ) = self._size_row(
            tr("Maximum dock length"),
            DOCK_LENGTH_RANGE,
            self._on_dock_length_changed,
            unit="%",
        )
        self._dock_group.add(self._dock_length)
        self._dock_scroll = Adw.SwitchRow(
            title=tr("Allow dock scrolling"),
            subtitle=tr("Keep icons at the exact size and scroll horizontally when full"),
        )
        self._dock_scroll.connect(
            "notify::active",
            self._on_dock_scroll_changed,
        )
        self._dock_group.add(self._dock_scroll)
        self._menu_side_row = self._build_menu_side_row()
        self._dock_group.add(self._menu_side_row)
        self._hover_row = self._build_hover_effect_row()
        self._dock_group.add(self._hover_row)
        (
            self._magnification,
            self._magnification_scale,
            self._magnification_label,
        ) = self._size_row(
            tr("Magnification intensity"),
            DOCK_MAGNIFICATION_RANGE,
            self._on_magnification_changed,
        )
        self._magnification.set_subtitle(
            tr("Choose how much nearby Dock icons grow."),
        )
        self._dock_group.add(self._magnification)
        self._dock_visibility = self._visibility_row(
            tr("Dock visibility"),
            self._on_dock_visibility_changed,
        )
        self._dock_group.add(self._dock_visibility)
        self._isolate_monitors = Adw.SwitchRow(
            title=tr("Separate apps by monitor"),
            subtitle=tr("Each dock shows only the apps open on its own monitor"),
        )
        self._isolate_monitors.connect(
            "notify::active",
            self._on_isolate_monitors_changed,
        )
        self._dock_group.add(self._isolate_monitors)
        self._indicator_row = self._build_indicator_style_row()
        self._dock_group.add(self._indicator_row)
        content.append(self._dock_group)

        self._panel_group = Adw.PreferencesGroup(
            title=tr("Panel"),
            description=tr("Configure the system panel appearance and visibility."),
        )
        (
            self._panel_opacity,
            self._panel_opacity_scale,
            self._panel_opacity_label,
        ) = self._opacity_row(tr("Panel transparency"), self._on_panel_opacity_changed)
        self._panel_group.add(self._panel_opacity)
        (
            self._panel_height,
            self._panel_height_scale,
            self._panel_height_label,
        ) = self._size_row(
            tr("Panel height"),
            PANEL_HEIGHT_RANGE,
            self._on_panel_height_changed,
        )
        self._panel_group.add(self._panel_height)
        self._panel_visibility = self._visibility_row(
            tr("Panel visibility"),
            self._on_panel_visibility_changed,
        )
        self._panel_group.add(self._panel_visibility)
        content.append(self._panel_group)

        self._session_group = Adw.PreferencesGroup(
            title=tr("Session"),
            description=tr("Choose how this layout starts after login."),
        )
        self._skip_startup_overview = Adw.SwitchRow(
            title=tr("Open desktop after login"),
            subtitle=tr("Skip the initial Activities overview for this layout."),
        )
        self._skip_startup_overview.connect(
            "notify::active",
            self._on_skip_startup_overview_changed,
        )
        self._session_group.add(self._skip_startup_overview)
        content.append(self._session_group)

        self._restore_group = Adw.PreferencesGroup()
        restore_row = Adw.ActionRow(
            title=tr("Restore layout defaults"),
            subtitle=tr("Reset appearance and session options for the active layout."),
        )
        restore_button = Gtk.Button(label=tr("Restore"))
        restore_button.set_valign(Gtk.Align.CENTER)
        restore_button.add_css_class("destructive-action")
        restore_button.connect("clicked", self._on_restore_defaults_clicked)
        restore_row.add_suffix(restore_button)
        restore_row.set_activatable_widget(restore_button)
        self._restore_group.add(restore_row)
        content.append(self._restore_group)

        scroll.set_child(content)
        self.append(scroll)

    def _build_menu_side_row(self) -> Adw.PreferencesRow:
        row = Adw.PreferencesRow()
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(12)
        box.set_margin_bottom(12)
        box.set_margin_start(12)
        box.set_margin_end(12)
        title = Gtk.Label(label=tr("Application menu position"), xalign=0)
        title.add_css_class("heading")
        box.append(title)
        hint = Gtk.Label(
            label=tr("Place the BigGnome menu at either end of the Dock."),
            wrap=True,
            xalign=0,
        )
        hint.add_css_class("dim-label")
        hint.add_css_class("caption")
        box.append(hint)

        flow = Gtk.FlowBox()
        flow.add_css_class("dock-menu-side-grid")
        flow.set_selection_mode(Gtk.SelectionMode.NONE)
        flow.set_min_children_per_line(2)
        flow.set_max_children_per_line(2)
        flow.set_column_spacing(10)
        flow.set_homogeneous(True)
        self._hover_flow = flow
        first_button = None
        for value, label in (("left", tr("Left")), ("right", tr("Right"))):
            button = self._build_menu_side_button(value, label)
            if first_button is None:
                first_button = button
            else:
                button.set_group(first_button)
            flow.append(button)
            self._menu_side_buttons[value] = button
        box.append(flow)
        row.set_child(box)
        return row

    def _build_menu_side_button(self, value: str, label: str) -> Gtk.ToggleButton:
        button = Gtk.ToggleButton()
        button.add_css_class("dock-menu-side-card")
        button.set_tooltip_text(tr("Place the application menu on the {side}").format(side=label))
        button.update_property([Gtk.AccessibleProperty.LABEL], [label])
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=7)
        box.set_margin_top(10)
        box.set_margin_bottom(9)
        box.set_margin_start(8)
        box.set_margin_end(8)
        preview = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        preview.add_css_class("dock-hover-preview")
        preview.set_halign(Gtk.Align.CENTER)
        preview.set_size_request(-1, 58)
        menu = Gtk.Box()
        menu.add_css_class("dock-menu-preview-menu")
        menu.set_size_request(30, 30)
        menu.set_valign(Gtk.Align.END)
        icons = []
        for _index in range(3):
            icon = Gtk.Box()
            icon.add_css_class("dock-hover-preview-icon")
            icon.set_size_request(30, 30)
            icon.set_valign(Gtk.Align.END)
            icons.append(icon)
        if value == "left":
            preview.append(menu)
        for icon in icons:
            preview.append(icon)
        if value == "right":
            preview.append(menu)
        box.append(preview)
        label_widget = Gtk.Label(label=label)
        label_widget.add_css_class("heading")
        box.append(label_widget)
        button.set_child(box)
        button.connect("toggled", self._on_menu_side_toggled, value)
        return button

    def _build_hover_effect_row(self) -> Adw.PreferencesRow:
        row = Adw.PreferencesRow()
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(12)
        box.set_margin_bottom(12)
        box.set_margin_start(12)
        box.set_margin_end(12)
        title = Gtk.Label(label=tr("Icon hover effect"), xalign=0)
        title.add_css_class("heading")
        box.append(title)
        hint = Gtk.Label(
            label=tr("Choose how dock icons react to the pointer."),
            wrap=True,
            xalign=0,
        )
        hint.add_css_class("dim-label")
        hint.add_css_class("caption")
        box.append(hint)
        flow = Gtk.FlowBox()
        flow.add_css_class("dock-hover-grid")
        flow.set_selection_mode(Gtk.SelectionMode.NONE)
        flow.set_min_children_per_line(3)
        flow.set_max_children_per_line(3)
        flow.set_column_spacing(10)
        flow.set_homogeneous(True)
        first_button = None
        for value, label in DOCK_HOVER_EFFECTS:
            button = self._build_hover_effect_button(value, label)
            if first_button is None:
                first_button = button
            else:
                button.set_group(first_button)
            flow.append(button)
            self._hover_buttons[value] = button
        box.append(flow)
        row.set_child(box)
        return row

    def _build_hover_effect_button(self, value: str, label: str) -> Gtk.ToggleButton:
        button = Gtk.ToggleButton()
        button.add_css_class("dock-hover-card")
        button.set_tooltip_text(tr("Use the {effect} hover effect").format(effect=label))
        button.update_property([Gtk.AccessibleProperty.LABEL], [label])
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=7)
        box.set_margin_top(10)
        box.set_margin_bottom(9)
        box.set_margin_start(8)
        box.set_margin_end(8)
        preview = Gtk.Box(
            orientation=Gtk.Orientation.HORIZONTAL,
            spacing=8 if value == "magnify" else 14,
        )
        preview.add_css_class("dock-hover-preview")
        preview.set_halign(Gtk.Align.CENTER)
        preview.set_size_request(-1, 58)
        sizes = (18, 23, 30, 23, 18) if value == "magnify" else (30, 30, 30)
        for index, size in enumerate(sizes):
            icon = Gtk.Box()
            icon.add_css_class("dock-hover-preview-icon")
            icon.set_size_request(size, size)
            icon.set_valign(Gtk.Align.END)
            if (value == "lift" and index == 1) or (value == "magnify" and index == 2):
                icon.add_css_class("dock-hover-preview-raised")
                if value == "lift":
                    icon.set_margin_bottom(8)
            preview.append(icon)
        box.append(preview)
        effect_label = Gtk.Label(label=label)
        effect_label.add_css_class("heading")
        box.append(effect_label)
        button.set_child(box)
        button.connect("toggled", self._on_hover_effect_toggled, value)
        return button

    def _build_indicator_style_row(self) -> Adw.PreferencesRow:
        row = Adw.PreferencesRow()
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(12)
        box.set_margin_bottom(12)
        box.set_margin_start(12)
        box.set_margin_end(12)

        title = Gtk.Label(label=tr("Running app indicator"), xalign=0)
        title.add_css_class("heading")
        box.append(title)
        hint = Gtk.Label(
            label=tr("Choose the mark shown below running applications."),
            wrap=True,
            xalign=0,
        )
        hint.add_css_class("dim-label")
        hint.add_css_class("caption")
        box.append(hint)

        flow = Gtk.FlowBox()
        flow.add_css_class("indicator-style-grid")
        flow.set_selection_mode(Gtk.SelectionMode.NONE)
        flow.set_min_children_per_line(3)
        flow.set_max_children_per_line(3)
        flow.set_column_spacing(10)
        flow.set_row_spacing(10)
        flow.set_homogeneous(True)

        first_button = None
        for value, label in INDICATOR_STYLES:
            button = self._build_indicator_style_button(value, label)
            if first_button is None:
                first_button = button
            else:
                button.set_group(first_button)
            flow.append(button)
            self._indicator_buttons[value] = button
        box.append(flow)
        row.set_child(box)
        return row

    def _build_indicator_style_button(
        self,
        value: str,
        label: str,
    ) -> Gtk.ToggleButton:
        button = Gtk.ToggleButton()
        button.add_css_class("indicator-style-card")
        button.set_tooltip_text(tr("Use the {style} indicator").format(style=label))
        button.update_property([Gtk.AccessibleProperty.LABEL], [label])

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=7)
        box.set_margin_top(10)
        box.set_margin_bottom(9)
        box.set_margin_start(8)
        box.set_margin_end(8)
        box.append(self._build_indicator_preview(value))
        style_label = Gtk.Label(label=label)
        style_label.add_css_class("heading")
        box.append(style_label)
        button.set_child(box)
        button.connect("toggled", self._on_indicator_style_toggled, value)
        return button

    @staticmethod
    def _build_indicator_preview(value: str) -> Gtk.Widget:
        sizes = {
            "dot": ((6, 6), (6, 6)),
            "hybrid": ((20, 4), (20, 4)),
            "desk-ux": ((8, 3), (18, 3)),
        }
        stage = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        stage.add_css_class("indicator-style-preview")
        stage.set_halign(Gtk.Align.FILL)
        stage.set_homogeneous(True)
        stage.set_size_request(-1, 72)
        for index in range(3):
            app = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=7)
            app.set_halign(Gtk.Align.CENTER)
            app.set_valign(Gtk.Align.CENTER)
            icon = Gtk.Box()
            icon.add_css_class("indicator-preview-icon")
            icon.set_size_request(28, 28)
            app.append(icon)
            indicator = Gtk.Box()
            indicator.add_css_class("indicator-preview-mark")
            indicator.add_css_class(f"indicator-preview-{value}")
            indicator.add_css_class(
                "indicator-preview-active" if index == 1 else "indicator-preview-inactive"
            )
            indicator.set_halign(Gtk.Align.CENTER)
            inactive_size, active_size = sizes[value]
            width, height = active_size if index == 1 else inactive_size
            indicator.set_size_request(width, height)
            app.append(indicator)
            stage.append(app)
        return stage

    @staticmethod
    def _opacity_row(
        title: str,
        callback,
    ) -> tuple[Adw.ActionRow, Gtk.Scale, Gtk.Label]:
        row = Adw.ActionRow(title=title)
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        transparent = Gtk.Label(label=tr("Transparent"))
        transparent.add_css_class("caption")
        box.append(transparent)

        scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 100, 1)
        scale.set_draw_value(False)
        scale.set_size_request(250, -1)
        scale.connect("value-changed", callback)
        box.append(scale)

        value = Gtk.Label(label="0%")
        value.set_width_chars(4)
        box.append(value)
        opaque = Gtk.Label(label=tr("Opaque"))
        opaque.add_css_class("caption")
        box.append(opaque)
        row.add_suffix(box)
        return row, scale, value

    @staticmethod
    def _visibility_row(title: str, callback) -> Adw.ComboRow:
        row = Adw.ComboRow(
            title=title,
            subtitle=tr("Choose how this component behaves on the desktop."),
            model=Gtk.StringList.new(list(VISIBILITY_LABELS)),
        )
        row.connect("notify::selected", callback)
        return row

    @staticmethod
    def _size_row(
        title: str,
        value_range: tuple[int, int],
        callback,
        *,
        min_label: str | None = None,
        max_label: str | None = None,
        unit: str = " px",
    ) -> tuple[Adw.ActionRow, Gtk.Scale, Gtk.Label]:
        row = Adw.ActionRow(title=title)
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        smaller = Gtk.Label(label=min_label or tr("Smaller"))
        smaller.add_css_class("caption")
        box.append(smaller)
        scale = Gtk.Scale.new_with_range(
            Gtk.Orientation.HORIZONTAL,
            value_range[0],
            value_range[1],
            1,
        )
        scale.set_draw_value(False)
        scale.set_size_request(250, -1)
        scale.connect("value-changed", callback)
        box.append(scale)
        value = Gtk.Label(label=f"0{unit}")
        value.set_width_chars(5)
        box.append(value)
        larger = Gtk.Label(label=max_label or tr("Larger"))
        larger.add_css_class("caption")
        box.append(larger)
        row.add_suffix(box)
        return row, scale, value

    def refresh(self) -> None:
        active_layout = Settings().get("active_layout", "")
        runtime_active = ExtMgr.is_enabled(RUNTIME_UUID)
        dock_active = ExtMgr.is_enabled(COMMUNITY_DOCK_UUID) or (
            runtime_active and active_layout in RUNTIME_DOCK_LAYOUTS
        )
        community_panel_active = ExtMgr.is_enabled(COMMUNITY_PANEL_UUID) or (
            runtime_active and active_layout in RUNTIME_TASKBAR_LAYOUTS
        )
        try:
            self._settings = (
                PanelDockSettings(
                    active_layout=active_layout,
                    dock_active=dock_active,
                    community_panel_active=community_panel_active,
                    runtime_active=runtime_active,
                )
                if runtime_active or dock_active or community_panel_active
                else None
            )
        except Exception:
            logging.getLogger("big-gnome-center").exception(
                "Cannot open the panel and dock settings"
            )
            self._settings = None
        dock_available = self._settings is not None and dock_active
        panel_available = self._settings is not None and (dock_active or community_panel_active)
        indicator_available = self._settings is not None and (dock_active or community_panel_active)
        hover_available = self._settings is not None and (dock_active or community_panel_active)
        magnification_available = (
            runtime_active and dock_available and active_layout in RUNTIME_DOCK_LAYOUTS
        )
        native_panel_available = (
            self._settings is not None and runtime_active and active_layout == "Minimal"
        )
        panel_available = panel_available or native_panel_available
        self._dock_group.set_visible(
            active_layout != "Classic" and (dock_available or indicator_available)
        )
        self._dock_group.set_sensitive(dock_available or indicator_available)
        self._panel_group.set_visible(panel_available)
        self._panel_group.set_sensitive(panel_available)
        self._panel_opacity.set_visible(panel_available)
        self._dock_opacity.set_visible(not community_panel_active)
        self._dock_size.set_visible(dock_available and not community_panel_active)
        self._dock_padding.set_visible(dock_available and not community_panel_active)
        self._dock_length.set_visible(dock_available and not community_panel_active)
        self._dock_scroll.set_visible(dock_available and not community_panel_active)
        position_available = runtime_active and dock_available and active_layout in DOCK_POSITIONS
        self._dock_position.set_visible(position_available)
        self._menu_side_row.set_visible(
            runtime_active
            and dock_available
            and active_layout == "BigGnome"
            and self._settings.dock_position() == "bottom"
        )
        self._hover_row.set_visible(hover_available and active_layout != "Classic")
        self._hover_buttons["magnify"].set_visible(magnification_available)
        hover_columns = 3 if magnification_available else 2
        self._hover_flow.set_min_children_per_line(hover_columns)
        self._hover_flow.set_max_children_per_line(hover_columns)
        self._magnification.set_visible(False)
        self._dock_visibility.set_visible(not community_panel_active)
        # Only a dock on every monitor can keep each monitor's apps apart.
        self._isolate_monitors.set_visible(
            runtime_active
            and dock_available
            and not community_panel_active
            and active_layout in RUNTIME_DOCK_LAYOUTS
            and self._settings.dock_on_every_monitor()
        )
        self._panel_height.set_visible(community_panel_active)
        self._panel_visibility.set_visible(panel_available)
        self._indicator_row.set_sensitive(indicator_available)
        session_available = (
            self._settings is not None
            and runtime_active
            and self._settings.runtime.supports_layout(active_layout)
        )
        self._session_group.set_sensitive(session_available)
        self._restore_group.set_sensitive(self._settings is not None)
        if community_panel_active:
            self._dock_group.set_title(tr("Taskbar"))
            self._dock_group.set_description(tr("Configure running application indicators."))
        elif not dock_available:
            self._dock_group.set_title(tr("Dock"))
            self._dock_group.set_description(tr("Available when Community Dock is active."))
        else:
            self._dock_group.set_title(tr("Dock"))
            self._dock_group.set_description(
                tr("Configure the Community Dock appearance and visibility.")
            )
        if not panel_available:
            self._panel_group.set_description(
                tr("Available when Community Dock or Community Panel is active.")
            )
        elif community_panel_active:
            self._panel_group.set_description(
                tr("Configure the Community Panel appearance and visibility.")
            )
        else:
            self._panel_group.set_description(
                tr("Configure the system panel appearance and visibility.")
            )
        if not self._settings:
            return

        self._syncing = True
        try:
            self._sync_control_values(
                active_layout=active_layout,
                position_available=position_available,
                dock_available=dock_available,
                community_panel_active=community_panel_active,
                hover_available=hover_available,
                magnification_available=magnification_available,
                indicator_available=indicator_available,
                panel_available=panel_available,
                session_available=session_available,
            )
        finally:
            self._syncing = False

    def _sync_control_values(
        self,
        *,
        active_layout: str,
        position_available: bool,
        dock_available: bool,
        community_panel_active: bool,
        hover_available: bool,
        magnification_available: bool,
        indicator_available: bool,
        panel_available: bool,
        session_available: bool,
    ) -> None:
        if position_available:
            self._dock_positions = DOCK_POSITIONS[active_layout]
            labels = {"bottom": tr("Bottom"), "left": tr("Left"), "right": tr("Right")}
            self._dock_position.set_model(
                Gtk.StringList.new([labels[value] for value in self._dock_positions])
            )
            self._dock_position.set_selected(
                self._dock_positions.index(self._settings.dock_position())
            )
        if dock_available:
            self._set_opacity(
                self._dock_opacity_scale,
                self._dock_opacity_label,
                self._settings.dock_opacity(),
            )
            self._dock_visibility.set_selected(
                VISIBILITY_VALUES.index(self._settings.dock_visibility())
            )
            self._set_size(
                self._dock_size_scale,
                self._dock_size_label,
                self._settings.dock_size(),
            )
            self._set_size(
                self._dock_padding_scale,
                self._dock_padding_label,
                self._settings.dock_padding(),
            )
            self._set_opacity(
                self._dock_length_scale,
                self._dock_length_label,
                self._settings.dock_length(),
            )
            self._dock_scroll.set_active(self._settings.dock_scroll())
            self._isolate_monitors.set_active(self._settings.dock_isolates_monitors())
            if active_layout == "BigGnome":
                self._menu_side_buttons[self._settings.dock_menu_side()].set_active(True)
        if hover_available:
            hover_effect = self._settings.dock_hover_effect()
            self._hover_buttons[hover_effect].set_active(True)
            self._magnification.set_visible(magnification_available and hover_effect == "magnify")
        if magnification_available:
            value = self._settings.dock_magnification()
            self._magnification_scale.set_value(value)
            self._magnification_label.set_label(f"{value}%")
        if indicator_available:
            self._indicator_buttons[self._settings.indicator_style()].set_active(True)
        if panel_available:
            self._set_opacity(
                self._panel_opacity_scale,
                self._panel_opacity_label,
                self._settings.panel_opacity(),
            )
            self._panel_visibility.set_selected(
                VISIBILITY_VALUES.index(self._settings.panel_visibility())
            )
            if community_panel_active:
                self._set_size(
                    self._panel_height_scale,
                    self._panel_height_label,
                    self._settings.panel_height(),
                )
        if session_available:
            self._skip_startup_overview.set_active(self._settings.skip_startup_overview())

    def _settings_for_write(self):
        active_layout = Settings().get("active_layout", "")
        if self._settings is None or self._settings.active_layout != active_layout:
            self.refresh()
        if self._settings is not None and self._settings.active_layout == active_layout:
            return self._settings
        return None

    @staticmethod
    def _set_opacity(scale: Gtk.Scale, label: Gtk.Label, value: int) -> None:
        scale.set_value(value)
        label.set_label(f"{value}%")

    @staticmethod
    def _set_size(scale: Gtk.Scale, label: Gtk.Label, value: int) -> None:
        scale.set_value(value)
        label.set_label(f"{value} px")

    def _on_dock_opacity_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._dock_opacity_label.set_label(f"{value}%")
        if not self._syncing and self._settings:
            self._settings.set_dock_opacity(value)

    def _on_panel_opacity_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._panel_opacity_label.set_label(f"{value}%")
        if self._syncing:
            return
        settings = self._settings_for_write()
        if settings:
            settings.set_panel_opacity(value)

    def _on_dock_size_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._dock_size_label.set_label(f"{value} px")
        if not self._syncing and self._settings:
            self._settings.set_dock_size(value)

    def _on_dock_padding_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._dock_padding_label.set_label(f"{value} px")
        if not self._syncing and self._settings:
            self._settings.set_dock_padding(value)

    def _on_dock_length_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._dock_length_label.set_label(f"{value}%")
        if not self._syncing and self._settings:
            self._settings.set_dock_length(value)

    def _on_dock_scroll_changed(self, row: Adw.SwitchRow, param) -> None:
        if self._syncing or not self._settings:
            return
        self._settings.set_dock_scroll(row.get_active())
        self._toast(tr("Dock scrolling updated"))

    def _on_panel_height_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._panel_height_label.set_label(f"{value} px")
        if not self._syncing and self._settings:
            self._settings.set_panel_height(value)

    def _on_magnification_changed(self, scale: Gtk.Scale) -> None:
        value = round(scale.get_value())
        self._magnification_label.set_label(f"{value}%")
        if not self._syncing and self._settings:
            self._settings.set_dock_magnification(value)

    def _on_dock_position_changed(self, row: Adw.ComboRow, param) -> None:
        if self._syncing or not self._settings:
            return
        selected = row.get_selected()
        if selected >= len(self._dock_positions):
            return
        position = self._dock_positions[selected]
        self._settings.set_dock_position(position)
        self._menu_side_row.set_visible(
            self._settings.active_layout == "BigGnome" and position == "bottom"
        )

    def _on_dock_visibility_changed(self, row: Adw.ComboRow, param) -> None:
        if self._syncing or not self._settings:
            return
        mode = VISIBILITY_VALUES[min(row.get_selected(), len(VISIBILITY_VALUES) - 1)]
        self._settings.set_dock_visibility(mode)
        self._toast(tr("Dock visibility updated"))

    def _on_panel_visibility_changed(self, row: Adw.ComboRow, param) -> None:
        if self._syncing or not self._settings:
            return
        mode = VISIBILITY_VALUES[min(row.get_selected(), len(VISIBILITY_VALUES) - 1)]
        self._settings.set_panel_visibility(mode)
        self._toast(tr("Panel visibility updated"))

    def _on_indicator_style_toggled(
        self,
        button: Gtk.ToggleButton,
        style: str,
    ) -> None:
        if self._syncing or not self._settings or not button.get_active():
            return
        self._settings.set_indicator_style(style)
        self._toast(tr("Indicator style updated"))

    def _on_hover_effect_toggled(
        self,
        button: Gtk.ToggleButton,
        effect: str,
    ) -> None:
        if self._syncing or not self._settings or not button.get_active():
            return
        self._settings.set_dock_hover_effect(effect)
        self._magnification.set_visible(effect == "magnify")
        self._toast(tr("Icon hover effect updated"))

    def _on_menu_side_toggled(
        self,
        button: Gtk.ToggleButton,
        side: str,
    ) -> None:
        if self._syncing or not self._settings or not button.get_active():
            return
        self._settings.set_dock_menu_side(side)
        self._toast(tr("Application menu position updated"))

    def _on_isolate_monitors_changed(self, row: Adw.SwitchRow, param) -> None:
        if self._syncing or not self._settings:
            return
        self._settings.set_dock_isolates_monitors(row.get_active())
        self._toast(tr("Dock monitor apps updated"))

    def _on_skip_startup_overview_changed(
        self,
        row: Adw.SwitchRow,
        param,
    ) -> None:
        if self._syncing or not self._settings:
            return
        self._settings.set_skip_startup_overview(row.get_active())
        self._toast(tr("Login start updated"))

    def _on_restore_defaults_clicked(self, button: Gtk.Button) -> None:
        if not self._settings:
            return
        self._settings.restore_layout_defaults()
        self.refresh()
        self._toast(tr("Layout appearance and session defaults restored"))
