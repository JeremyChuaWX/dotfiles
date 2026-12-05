#!/usr/bin/env bash
# Link user.js and chrome/userChrome.css into every Zen install's default profile.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ZEN_DIR="$HOME/Library/Application Support/zen"
PROFILES_INI="$ZEN_DIR/profiles.ini"

if [ ! -f "$PROFILES_INI" ]; then
    echo "skipping zen: no profile yet, launch Zen once and rerun $0"
    exit 0
fi

link() {
    local src="$1" dest="$2"
    mkdir -p "$(dirname "$dest")"
    if [ -e "$dest" ] && [ ! -L "$dest" ]; then
        mv "$dest" "$dest.bak"
        echo "  backed up existing $(basename "$dest") to $(basename "$dest").bak"
    fi
    ln -sfn "$src" "$dest"
    echo "  linked $(basename "$dest")"
}

linked=0
# Default= lines in [Install...] sections name each install's default profile
while IFS= read -r rel; do
    profile="$ZEN_DIR/$rel"
    [ -d "$profile" ] || continue
    echo "zen profile: $rel"
    link "$SCRIPT_DIR/user.js" "$profile/user.js"
    link "$SCRIPT_DIR/userChrome.css" "$profile/chrome/userChrome.css"
    linked=$((linked + 1))
done < <(awk -F= '/^\[Install/{inst=1; next} /^\[/{inst=0} inst && $1=="Default"{print $2}' "$PROFILES_INI")

if [ "$linked" -eq 0 ]; then
    echo "skipping zen: no default profile found in $PROFILES_INI"
fi
echo "restart Zen to apply changes"
