# gjs-smooth

GJS, the JavaScript engine binding that GNOME Shell runs on, with one change: a
forced garbage collection runs in short slices instead of in one go.

## Why

GNOME Shell draws the screen and runs its JavaScript, extensions included, on the
same main loop. GJS collects the whole heap 10 seconds after a wrapped object is
released, and in practice an active desktop releases some all the time. Until the
collection ends nothing is drawn, so games, videos and animations of every program
skip frames every 10 seconds ([gjs#217]).

## What changes

A collection does 3 ms of work, gives the main loop 4 ms, and goes on until it is
done. As much memory is freed, as often. `sliced-gc.patch` is the whole change.

Limits:

- The heap is not compacted, because compacting cannot be interrupted. Upstream
  compacts only when the resident set grows by 25%.
- The first collection after the start of the shell can still have one longer
  slice, since the start of the sweep cannot be interrupted either.
- Stalls with another cause, such as a costly blur or a busy extension, stay.

## Build and install

```bash
makepkg -si
```

Log out and in again: the running shell keeps the library it started with. Big
GNOME Center depends on this package, so to go back to the original collection set
`GJS_GC_SLICE_MS=0` (see Settings) instead of removing it.

`gjs` stays installed. This package adds only its library, in `/usr/lib/gjs-smooth/`,
so pacman never has to ask about replacing `gjs` and other packages can depend on
this one. `select-library`, run by a pacman hook, points the dynamic linker there
through `/etc/ld.so.conf.d/00-gjs-smooth.conf` while both have the same version.
When `gjs` moves ahead, the hook takes that file away and every program loads the
original library until this package is rebuilt.

## Settings

`GJS_GC_SLICE_MS` is the work per slice in milliseconds, 3 by default. `0` restores
the collection in one go, which is useful to compare. For the shell, set it in
`~/.config/environment.d/gjs.conf`.

## Check

`sliced-gc.js` fails when a collection leaves dropped objects behind or holds the
main loop for more than 8 ms:

```bash
gjs -m sliced-gc.js
GJS_GC_SLICE_MS=0 gjs -m sliced-gc.js   # fails: the stall comes back
```

## New GJS versions

When the distribution moves to a newer GJS, set `pkgver`, check that the patch
applies, run the checks and rebuild. Rebuild it too when `gjs` is released again with
the same version, since the hook compares only the version. Drop this
package once GJS solves gjs#217.

`check-gjs-version.sh` compares this recipe with Arch's `gjs` and tries the patch on
the new version. It exits 0 when they match, 1 when only a rebuild is due, 2 when the
patch needs porting and 3 when it could not check.

## Credits

[gjs-frame-gc] first measured slicing these collections and published a patch;
this one was written separately after reading it. GJS is licensed under MIT and
LGPL-2.0-or-later, and so is the patch.

[gjs#217]: https://gitlab.gnome.org/GNOME/gjs/-/issues/217
[gjs-frame-gc]: https://github.com/d101c/gjs-frame-gc
