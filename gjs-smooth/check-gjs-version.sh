#!/usr/bin/env bash
# Says whether Arch ships a GJS newer than this recipe, and whether the patch
# still applies to it.
# Exit status: 0 same version, 1 new version and the patch applies,
# 2 new version and the patch no longer applies, 3 the check could not run.
#   check-gjs-version.sh [VERSION]   compare with VERSION instead of Arch's
set -euo pipefail

die() {
    printf '%s\n' "$*" >&2
    exit 3
}

here=$(cd "$(dirname "$0")" && pwd)
ours=$(sed -n 's/^pkgver=//p' "$here/PKGBUILD")

latest=${1-}
if [[ -z $latest ]]; then
    package=$(curl -fsS --max-time 30 https://archlinux.org/packages/extra/x86_64/gjs/json/) ||
        die "Arch's package page did not answer"
    latest=$(jq -er .pkgver <<<"$package") || die "Arch's package page names no version"
fi
[[ $latest == +([0-9.]) ]] || die "Unexpected GJS version: $latest"

if [[ $latest == "$ours" ]]; then
    printf 'gjs-smooth %s matches gjs in Arch.\n' "$ours"
    exit 0
fi

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git clone -q --depth 1 --branch "$latest" https://gitlab.gnome.org/GNOME/gjs.git "$work/gjs" \
    2>"$work/log" || die "GJS $latest could not be fetched: $(<"$work/log")"

printf 'Arch ships gjs %s, gjs-smooth is still %s and steps aside.\n' "$latest" "$ours"
if git -C "$work/gjs" apply --check "$here/sliced-gc.patch"; then
    printf 'The patch applies: set pkgver, refresh b2sums, run the checks and rebuild.\n'
    exit 1
fi
printf 'The patch no longer applies: port it before rebuilding.\n'
exit 2
