#!/usr/bin/env bash
# Installs, upgrades and removes a package of Linux with the package manager of the system, as root:
#
#   scripts/test-linux-package.sh <package.deb | package.rpm>
#
# It starts from the package of 1.5.0, whose scripts lost the command `rakkomik` when they were replaced, and checks that
# the command is there after each installation and gone after the removal. The package manager also has to find the
# dependencies. The system is changed: run it in a container or on a runner (build-app.yml does).
set -euo pipefail

package=$(realpath "$1")
base=1.5.0
link=/usr/bin/rakkomik
releases=https://github.com/akn19/rakkomik/releases/download

case "$package" in
    *.deb) install() { apt-get install -y --allow-downgrades "$1"; }; remove() { apt-get remove -y rakkomik; } ;;
    *.rpm) install() { dnf install -y --nogpgcheck "$1"; }; remove() { dnf remove -y rakkomik; } ;;
    *) echo "No package of Linux: $package"; exit 1 ;;
esac

works() {
    if [ ! -x "$link" ]; then
        echo "::error::$1: $link is missing or leads nowhere"
        ls -l "$link" || true
        exit 1
    fi
    echo "OK $1: $link -> $(readlink -f "$link")"
}

name=$(basename "$package")
old=$(mktemp -d)/${name/_*_linux/_${base}_linux}
curl -fsSL --retry 3 -o "$old" "$releases/v$base/$(basename "$old")"
# the package manager reads the file as a user of its own
chmod -R a+rX "$(dirname "$old")"

install "$old"
works "installation of $base"
install "$package"
works "upgrade from $base"
remove
if [ -e "$link" ] || [ -L "$link" ]; then
    echo "::error::the removal left $link"
    exit 1
fi
echo "OK removal: $link is gone"
install "$package"
works "installation"
