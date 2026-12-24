<h1 align="center">Big Gnome Center</h1>

<p align="center">
  A GTK4 and libadwaita appearance manager for GNOME.
</p>

<p align="center">
  Switch complete desktop layouts, tune fonts and themes, add visual effects,
  tile windows from the keyboard, and manage GNOME Shell extensions from one
  application.
</p>

<p align="center">
  <img alt="Application version" src="https://img.shields.io/badge/version-3.5.3-3584e4.svg">
  <img alt="License" src="https://img.shields.io/badge/license-MIT%20%2B%20GPL--2.0%2B%20%2B%20GPL--3.0%2B-green.svg">
  <img alt="Python 3.10 or newer" src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg?logo=python&logoColor=white">
  <img alt="GTK 4" src="https://img.shields.io/badge/GTK-4-4a86cf.svg?logo=gnome&logoColor=white">
  <img alt="GNOME Shell 45 through 51" src="https://img.shields.io/badge/GNOME_Shell-45--51-4a86cf.svg?logo=gnome&logoColor=white">
  <img alt="1941 tests" src="https://img.shields.io/badge/tests-1941-success.svg">
  <img alt="29 translations" src="https://img.shields.io/badge/i18n-29_languages-9141ac.svg">
</p>

Big Gnome Center is the appearance-management application developed
for [BigCommunity Linux](https://communitybig.org). It applies curated GNOME
desktop profiles and brings the related appearance and extension controls into
a single responsive interface.

## Features

- **Layouts** — Choose between BigGnome, Desk UX, Hybrid, G-Unity, Classic,
  and Minimal. Applying a layout creates a dconf backup automatically and can
  be undone from the success notification.
- **Per-layout snapshots** — Changes made after applying a layout are saved.
  When returning to it, choose between resuming the customized state and
  restoring the bundled original.
- **Live switching** — The bundled GNOME Shell helper coordinates extension
  transitions and stylesheet reloads inside the Shell. The selected profile is
  also written atomically to `~/.config/dconf/settings.gnome` for the next
  login.
- **Fonts** — Set interface, document, and monospace fonts; configure hinting,
  antialiasing, and text scale; search Google Fonts and install a family for
  the current user.
- **Themes** — Select one of ten GNOME accent colors and browse, preview,
  filter, and apply installed icon themes. Papient folders follow the accent
  on GNOME 50/51 through user-local inherited themes; original assets and
  unrelated icon themes remain untouched. See [folder accents](docs/FOLDER_ACCENTS.md).
- **Desktop** — Control desktop icons, application-menu style, Super-key
  behavior, and notification placement independently from layout snapshots.
- **Behavior** — Change GNOME behavior that GNOME Settings does not show:
  middle-click paste, the key that moves and resizes windows, title-bar click
  actions, and window activation on hover.
- **Panel and Dock** — Configure opacity, visibility, intelligent hiding, and
  running-application indicator styles for the bundled Community components.
- **Effects** — Install, enable, disable, configure, or remove Desktop Cube,
  Magic Lamp, and Compiz Windows from visual cards with previews.
- **Frosted Glass** — Apply overview blur on GNOME 50. GNOME 51 also supports
  independent blur for application windows, panels, docks, layout menus, and
  Quick Settings. Configure strength, material opacity, rendering mode,
  application exceptions, and maximized, fullscreen, or power-saving behavior.
- **Window tiling** — Big Tiling organizes the windows of a workspace from
  the keyboard. Each workspace is free or organized, and
  <kbd>Super</kbd>+<kbd>T</kbd> switches the current one. Dragging a window
  shows where it will land. It ships disabled.
- **Launcher** — Big Launcher opens with <kbd>Super</kbd>+<kbd>Space</kbd>
  and searches applications, open windows, and system commands. It also works
  as a calculator. It ships disabled.
- **Extensions** — Manage featured and installed extensions or search
  [extensions.gnome.org](https://extensions.gnome.org) without leaving the
  app. Search results support sorting, GNOME-version compatibility filtering,
  pagination, screenshots, ratings, recent comments, and direct installation.
- **Extension updates** — Check user-installed extensions individually or in
  bulk. A session monitor can notify about updates while the main window is
  closed; automatic updates remain opt-in.
- **Backups** — Create, restore, and delete full dconf snapshots from the main
  menu. The ten newest automatic or manual backups are retained by default.
- **Community Menu** — A bundled applications-menu extension used by the
  distribution layouts, independent from ArcMenu.
- **Localization** — Gettext catalogs are included for 29 languages.

## Walkthrough

Watch an English interface tour recorded on **GNOME 51 with Frosted Glass**.
Explore layouts, fonts, themes, desktop and panel settings, visual effects,
extensions, and startup applications in both light and dark themes. The tour
was recorded before the Behavior, Window Tiling, and Launcher pages existed;
the screenshots below show the current interface.

<p align="center">
  <img src="docs/screenshots/big-gnome-center-demo.gif" alt="Big Gnome Center interface tour in English, with light and dark themes and background blur" width="1000">
</p>

<details>
<summary>Light and dark screenshots</summary>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/layouts-light.webp" alt="Six desktop layouts in the light theme"><br>
      <sub>Layouts and saved customizations.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/themes-light.webp" alt="GNOME accent colors in the light theme"><br>
      <sub>Accent colors, icons, and cursors.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/effects-dark.webp" alt="Frosted Glass controls in the dark theme"><br>
      <sub>Blur for windows and GNOME Shell surfaces.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/extensions-dark.webp" alt="Featured extensions in the dark theme"><br>
      <sub>Featured and installed desktop extensions.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/tiling-dark.webp" alt="Window Tiling page with Big Tiling enabled, in the dark theme"><br>
      <sub>Window tiling settings with a live preview.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/launcher-dark.webp" alt="Launcher page with Big Launcher enabled, in the dark theme"><br>
      <sub>Launcher key, search sources, and look.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/tiling-desktop.webp" alt="Desktop with three windows organized by Big Tiling"><br>
      <sub>A workspace organized with Super+T.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/launcher-desktop.webp" alt="Big Launcher open over the desktop, listing results for a search"><br>
      <sub>The launcher searching applications and commands.</sub>
    </td>
  </tr>
</table>

</details>

## Requirements

- Linux with GNOME Shell 50–51. Overview blur requires GNOME Shell 50; the
  complete Frosted Glass surface backend requires GNOME Shell 51. The remaining
  Big Gnome Center features continue to support earlier listed versions.
  Big Tiling and Big Launcher require GNOME Shell 50 or 51.
- Python 3.10 or newer.
- PyGObject with GTK 4, libadwaita 1, and Pango bindings.
- `dconf`, `gsettings`, `gnome-extensions`, and
  `glib-compile-schemas`.
- The GNOME Shell extensions required by each layout. The Arch package declares
  the complete set in [`package/PKGBUILD`](package/PKGBUILD).
- Network access for extensions.gnome.org, extension updates, screenshots, and
  Google Fonts.

## Installation

Community Dock and Community Panel use their own extension UUIDs, so installing
this package does not remove or overwrite external Dash to Dock or Dash to
Panel installations. Applying a bundled layout disables those external
extensions and writes the shared dock/panel settings used by that layout; the
external packages remain installed and can be enabled again manually.

After upgrading from a release that used `@bigcommunity.org` extension UUIDs,
log out and back in once. The session guard migrates the helper, Community Menu,
and Big Shot UUIDs while preserving unrelated enabled and disabled extensions.

### BigCommunity or supported Arch repository

```sh
sudo pacman -S big-gnome-center
```

### Build the Arch package

Install `base-devel` and Git first, then run:

```sh
git clone https://github.com/big-comm/big-gnome-center.git
cd big-gnome-center/package
makepkg -si
```

### Manual system install

This method copies the application files but does not install distro packages.
Install the requirements and layout extension dependencies first.

```sh
git clone https://github.com/big-comm/big-gnome-center.git
cd big-gnome-center
sudo cp -a usr/. /usr/
sudo cp -a etc/. /etc/
sudo glib-compile-schemas /usr/share/glib-2.0/schemas
```

Log out and back in after a manual install so the helper guard and bundled
GNOME Shell extensions are discovered for the new session.

## Usage

Open **Big Gnome Center** from the application grid or run:

```sh
big-gnome-center
```

The sidebar contains eleven pages:

- **Layouts** — Apply or resume a desktop profile.
- **Fonts** — Change font families, rendering, scale, and Google Fonts.
- **Themes** — Change accent colors, icon themes, and cursors.
- **Desktop** — Configure desktop icons, the application menu, and
  notification placement.
- **Panel and Dock** — Configure the active Community panel, taskbar, or dock.
- **Behavior** — Configure mouse, window, and title-bar behavior.
- **Effects** — Configure Frosted Glass and manage the three featured
  visual-effect extensions.
- **Window Tiling** — Turn Big Tiling on and configure it.
- **Launcher** — Turn Big Launcher on and choose its key, search sources,
  and colors.
- **Extensions** — Use the Featured, Browse, and Installed views.
- **Startup Applications** — Manage applications launched with the session.

The main menu provides **Check for updates**, **Auto-update extensions**,
**Backups…**, and **About**. Press <kbd>Ctrl</kbd>+<kbd>Q</kbd> to quit.

### Window tiling and launcher

Both features are GNOME Shell extensions bundled with the application. Turn
them on from their pages; nothing changes until you do.

| Key | Action |
| --- | --- |
| <kbd>Super</kbd>+<kbd>T</kbd> | Organize the current workspace, or release it |
| <kbd>Super</kbd>+<kbd>Shift</kbd>+arrows | Swap the focused window with its neighbor |
| <kbd>Super</kbd>+<kbd>Alt</kbd>+arrows | Move the nearest edge to resize |
| <kbd>Super</kbd>+<kbd>O</kbd> | Focus mode |
| <kbd>Super</kbd>+<kbd>Space</kbd> | Open the launcher |

The Window Tiling page lists every shortcut and lets you add shortcuts that
open applications.

- **GNOME shortcuts.** While an extension is on, the GNOME shortcuts that use
  the same keys are released, for example <kbd>Super</kbd>+arrows for
  half-screen tiling and <kbd>Super</kbd>+<kbd>Space</kbd> for the input
  source. They come back in their original order when it is turned off.
  <kbd>Shift</kbd>+<kbd>Super</kbd>+<kbd>Space</kbd> keeps switching the
  input source.
- **Layout switches.** Applying a layout keeps both extensions on or off as
  you left them, with their settings.
- **Several monitors.** GNOME keeps workspaces on the main monitor by default,
  so windows on the other monitors stay free. With more than one monitor, the
  Window Tiling page shows **Organize every monitor**, which changes that
  GNOME setting.

> [!IMPORTANT]
> Layout files are complete dconf profiles. Review the bundled profiles before
> adapting the application to another distribution. The app creates a backup
> before each switch, but dconf settings covered by the selected profile will
> change.

## User data

| Path | Purpose |
| --- | --- |
| `~/.config/big-gnome-center/settings.json` | Application preferences and active-layout state |
| `~/.config/big-gnome-center/backups/` | Full dconf backups |
| `~/.config/big-gnome-center/layout-snapshots/` | Customized state saved for each layout |
| `~/.config/dconf/settings.gnome` | Profile persisted for the next GNOME login |
| `~/.cache/big-gnome-center/` | Extension metadata, screenshots, and Google Fonts catalog cache |
| `~/.local/share/fonts/big-gnome-center/google-fonts/` | Google Fonts installed for the current user |

Set `BIG_GNOME_CENTER_N_KEEP` before starting the app to change the default
backup retention count of 10. The former `LAYOUT_SWITCHER_N_KEEP` name remains
accepted during migration.

## Development

Run directly from a checkout:

```sh
python3 usr/share/big-gnome-center/main.py
```

Install the development tools in your environment, then run the focused
project checks:

```sh
ruff check .
ruff format --check .
python3 -m pytest tests/ -q
```

The suite currently contains 1941 tests. 47 of them need a graphical session
and are skipped without one.

### Project structure

```text
etc/xdg/autostart/                 Session helper and update monitor startup
package/                           Arch Linux package recipe and install hooks
gjs-smooth/                        Package of GJS with the garbage collection in slices
mutter-smooth/                     Package of Mutter with less work behind glass windows
tests/                             Service, layout, helper, extension, and asset tests
usr/bin/                           Application and helper-guard launchers
usr/share/applications/            Desktop entry
usr/share/gnome-shell/extensions/  Layout helper, Community components, Frosted Glass,
                                   Big Tiling, and Big Launcher
usr/share/big-gnome-center/
├── main.py                        Adw.Application entry point
├── constants.py                   Application metadata and curated resources
├── layout_applier.py              Live layout-switch orchestration
├── backup_manager.py              Full dconf backup and restore
├── snapshot_manager.py            Per-layout customized snapshots
├── extension_manager.py           Extension lifecycle operations
├── ego_client.py                  extensions.gnome.org client
├── ego_cache.py                   Metadata and screenshot cache
├── update_checker.py              Extension update detection and apply
├── extension_update_monitor.py    Background checks and notifications
├── google_fonts.py                User-level Google Fonts installer
├── theme_manager.py               Accent, icon, and color-scheme integration
├── helper_client.py               D-Bus client for the Shell helper
├── app_shortcuts.py               Shortcut capture and conflict checks for bundled extensions
├── layouts/                       Bundled complete dconf profiles
├── icons/                         Layout preview artwork
├── effects/                       Visual-effect preview images
└── ui/                            GTK4/libadwaita pages, dialogs, and widgets
usr/share/locale/                  PO sources and compiled MO catalogs
```

Frosted Glass architecture, GNOME 51 constraints, runtime validation, and
agent handoff notes are in [`docs/FROSTED_GLASS.md`](docs/FROSTED_GLASS.md).

### Layout file format

Layout files are absolute dconf dumps. Generate them in a configured GNOME
session with:

```sh
dconf dump / > usr/share/big-gnome-center/layouts/<layout-name>.txt
```

Do not generate them from `/org/gnome/shell/`: a layout can contain settings
outside that subtree and the loader expects absolute section paths.

## Translations

The application ships compiled `big-gnome-center` catalogs for:

> bg · cs · da · de · el · en · es · et · fi · fr · he · hr · hu · is · it
> · ja · ko · nb · nl · pl · pt · pt_BR · ro · ru · sk · sv · tr · uk · zh

User-facing Python strings use `tr()`. The source template is
`usr/share/locale/big-gnome-center.pot`; locale sources are stored as
`usr/share/locale/<locale>.po` and compiled into the corresponding
`LC_MESSAGES` directory.

Example update workflow:

```sh
find usr/share/big-gnome-center -name '*.py' -print0 \
  | xargs -0 xgettext --keyword=tr --language=Python --from-code=UTF-8 \
      --output=usr/share/locale/big-gnome-center.pot \
      --package-name=big-gnome-center

msgmerge --update usr/share/locale/<locale>.po \
  usr/share/locale/big-gnome-center.pot

mkdir -p usr/share/locale/<locale>/LC_MESSAGES
msgfmt --check --output-file=usr/share/locale/<locale>/LC_MESSAGES/big-gnome-center.mo \
  usr/share/locale/<locale>.po
```

The bundled Community Menu maintains its own `community-menu` gettext domain.
The unified Shell runtime also owns local `dashtodock` and `dash-to-panel`
catalogs. All three domains cover the same 29 languages. Big Tiling and Big
Launcher take their strings from the `big-gnome-center` domain.

## License

Big Gnome Center is distributed under the [MIT License](LICENSE).
The bundled Community Menu is a modified GPL-2.0-or-later derivative; see its
[`COPYING`](usr/share/gnome-shell/extensions/community-menu@communitybig.org/COPYING)
and [`UPSTREAM.md`](usr/share/gnome-shell/extensions/community-menu@communitybig.org/UPSTREAM.md)
files. Big Tiling and Big Launcher are GPL-3.0-or-later; each extension
directory holds its `COPYING` file. Additional asset licensing is documented under `usr/share/licenses/`.
