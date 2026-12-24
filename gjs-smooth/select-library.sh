#!/bin/sh
# Loads the library of gjs-smooth while it has the version of the installed gjs.
# After a newer gjs, programs may need what only its own library has.
set -eu
conf=/etc/ld.so.conf.d/00-gjs-smooth.conf
version=$(cat /usr/lib/gjs-smooth/version)
if grep -qx "Version: $version" /usr/lib/pkgconfig/gjs-1.0.pc; then
    echo /usr/lib/gjs-smooth >"$conf"
else
    rm -f "$conf"
fi
ldconfig
