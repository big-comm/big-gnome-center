#!/bin/sh
# Loads the library of gjs-smooth while it has the version of the installed gjs and
# GNOME Shell finds every library and symbol with it. Otherwise, or with --restore,
# every program loads the one of gjs.
set -eu
ours=/usr/lib/gjs-smooth
conf=/etc/ld.so.conf.d/00-gjs-smooth.conf

fits() {
    [ "${1-}" != --restore ] &&
        grep -sqxF "Version: $(cat $ours/version)" /usr/lib/pkgconfig/gjs-1.0.pc ||
        return 1
    set -- $ours/libgjs.so.0
    [ ! -e /usr/bin/gnome-shell ] || set -- "$@" /usr/bin/gnome-shell
    checked=$(LD_LIBRARY_PATH=$ours ldd -r "$@" 2>&1) &&
        case $checked in *'not found'* | *'undefined symbol'*) false ;; esac
}

if fits "$@"; then
    echo $ours >$conf
else
    rm -f $conf
fi
ldconfig
