# mutter-smooth

The libraries of Mutter, GNOME Shell's window manager, with less work for a window
that shows a blurred background (glass).

## Why

Mutter blurs again everything behind a glass window whenever anything in front of it
redraws. A video or a game playing over a glass window pays for a full blur in every
frame, although nothing behind the glass changed.

## What changes

- The blurred background is kept, and used again while only the glass window, or
  something in front of it, redraws ([mr-5545], extended by
  `reuse-backdrop-in-front.patch`).
- The part of a glass window next to an opaque window in front of it no longer shows
  old content, a defect of the original Mutter.
- The wallpaper is converted to the color of the monitor once instead of in every
  frame ([mr-5511]), and offscreen buffers stop reserving memory they never use.

An animation over a glass window, drawn by the processor on a virtual machine:

| | mutter | mutter-smooth |
|---|---|---|
| Frames per second | 52 to 56 | 197 to 228 |
| GNOME Shell, share of one core | 289 to 302% | 100 to 122% |
| GNOME Shell, memory | 364 to 366 MB | 356 to 357 MB |

On an Intel GPU, the Shell also takes about 20 MB less graphics memory with one
1920x1200 monitor.

## Build and install

```bash
makepkg -si
```

Log out and in again: the running shell keeps the libraries it started with. Big GNOME
Center depends on this package.

`mutter` stays installed. This package adds only its libraries, in
`/usr/lib/mutter-smooth/`. `select-library`, run by a pacman hook, makes programs load
them:

- `/etc/ld.so.conf.d/00-mutter-smooth.conf` puts the directory first for the dynamic
  linker;
- three links in `/usr/lib/mutter-<API>/` point to it, because GNOME Shell loads those
  libraries by path. `pacman -Qkk mutter` lists them as altered.

It does so only while both packages have the same version and no library or symbol is
missing. Otherwise, and when this package is removed, everything loads the original
Mutter. A second hook restores the original before every upgrade, so an interrupted one
never leaves the two mixed.

## New Mutter versions

The recipe takes the version of `mutter` in the repositories, so a rebuild follows it:
nothing to edit. The build stops when a patch no longer applies, or when the result
cannot start a session and keep a window open. A daily job in [build-package] asks for
that rebuild. It does not see a change to this recipe alone: raise `pkgrel` and build
that by hand.

Drop a patch once its merge request is in a release, and the package once all are.

## Credits

[mr-5545] is by Kristof Imeri and [mr-5511] by Pavel Ondračka. Mutter is licensed under
GPL-2.0-or-later, and so are the patches.

[mr-5545]: https://gitlab.gnome.org/GNOME/mutter/-/merge_requests/5545
[mr-5511]: https://gitlab.gnome.org/GNOME/mutter/-/merge_requests/5511
[build-package]: https://github.com/big-comm/build-package
