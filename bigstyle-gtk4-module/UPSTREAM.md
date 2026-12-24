# BigStyle GTK 4 module

Copied from BigStyle (`packages/gtk4-module`, `Makefile` and `src/`), with the
local changes listed below:

- Repository: https://github.com/biglinux/bigstyle
- Branch: `dev-bigbruno`
- Commit: `ee8ae2b6dbdde2eb16d773f0c064e1c4327f3eb8`
  ("gtk4-module: drop a window's own backdrop-filter where it asks the blur")
- Author: Bruno Gonçalves
- License: GPL-3.0-or-later

Why it is here: GTK's `backdrop-filter` redraws the window backdrop on every
frame. The module asks Mutter for the same blur and drops that redraw (see
`docs/FROSTED_GLASS.md`).

BigStyle has since removed its GTK 4 module: big-compositor blurs translucent
windows itself. This directory is therefore the module's only home, and changes
land here. It installs at the path BigStyle used, and the `bigstyle` package
installs beside this one. Should BigStyle ship a GTK 4 module again, the two
must not both load: each would create a background-effect object for the same
surface, a Wayland protocol error that ends the program.

In big-compositor and KDE sessions the module still asks for KDE's blur and adds
its own window frame, which BigStyle stopped doing for GTK 4 windows there.

## Local changes

- `src/bigstyle-gtk4.c`: `backdrop_shape` returns NULL when the window has no
  frame to read, and `apply` then keeps the blur and reads the next frame.
  Without it a window resized while its surface is frozen (hidden behind
  another window, waiting for the compositor's frame callback) loses its blur
  until the program restarts.
- `src/bigstyle-gtk4.c`, `src/background-effect.c`: the blur request leaves out
  the part the window's own content hides. `follow_cover` reads the opaque part
  of every drawn frame, and `blur_covers` says whether the region already asked
  for still holds the visible one.
