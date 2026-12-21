#!/bin/bash
set -e

STOW_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_DIR="$HOME"

echo "Dotfiles setup"
echo "=============="
echo "Source: $STOW_DIR"
echo "Target: $TARGET_DIR"

if ! command -v stow &> /dev/null; then
    echo "error: stow not found"
    exit 1
fi

cd "$STOW_DIR"
shopt -s dotglob # so that */ also matches a package's dot directories, which most of them are
pkgs=()
for pkg in */; do
    [ -f "$pkg/.stow-package" ] || continue
    pkgs+=("${pkg%/}")
    # make the package's top-level directories, so that stow links what is in them: linking
    # ~/.claude or ~/.local itself would put whatever is later written there into this repository
    # (a directory that is already such a link stays one)
    for dir in "$pkg"*/; do
        [ -d "$dir" ] && mkdir -p "$TARGET_DIR/${dir#"$pkg"}"
    done
done
# and ~/.local/bin, one level down: installers put their own commands there (claude does)
mkdir -p "$TARGET_DIR/.local/bin"
echo "stowing ${pkgs[*]} ..."
# restow, so that links to files that have since been deleted are removed, and in one run of stow,
# which is several times faster than a run per package and changes nothing if any of them conflicts
stow -R "${pkgs[@]}" # .stowrc, in this directory, sets the target and what to ignore

echo
echo "done!"
