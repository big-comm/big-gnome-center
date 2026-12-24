#!/bin/sh
# Loads the libraries of mutter-smooth while they have the version of the installed
# mutter and GNOME Shell finds every library and symbol with them. Otherwise, or with
# --restore, every program loads what the mutter package ships.
set -eu
ours=/usr/lib/mutter-smooth
conf=/etc/ld.so.conf.d/00-mutter-smooth.conf
api=$(cat $ours/api)
dir=/usr/lib/mutter-$api

fits() {
    [ "${1-}" != --restore ] &&
        grep -sqxF "Version: $(cat $ours/version)" "/usr/lib/pkgconfig/libmutter-$api.pc" ||
        return 1
    set -- "$ours/libmutter-$api.so.0"
    [ ! -e /usr/bin/gnome-shell ] || set -- "$@" /usr/bin/gnome-shell
    checked=$(LD_LIBRARY_PATH=$ours ldd -r "$@" 2>&1) &&
        case $checked in *'not found'* | *'undefined symbol'*) false ;; esac
}

if fits "$@"; then
    echo $ours >$conf
    target=$ours/
else
    rm -f $conf
    target=
fi
# GNOME Shell loads these from Mutter's own directory, by path.
for name in mtk cogl clutter; do
    lib=libmutter-$name-$api.so.0
    if [ -e "$dir/$lib.0.0" ]; then
        ln -sfT "$target$lib.0.0" "$dir/$lib"
    fi
done
ldconfig
