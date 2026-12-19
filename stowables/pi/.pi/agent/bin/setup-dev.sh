#!/bin/sh
set -eu

# Pi provides these packages at runtime. Tests must resolve the same installation.
root=$(npm root --global)
# npm resolves fnm's default alias to a version the updater will uninstall.
# Keep the alias only when it names this exact installation, not a different `fnm use`.
default="${FNM_DIR:-${root%/node-versions/*}}/aliases/default/lib/node_modules"
if [ "$default" -ef "$root" ]; then root=$default; fi
sdk="$root/@earendil-works/pi-coding-agent"
if [ ! -f "$sdk/package.json" ]; then
    echo "Install Pi globally with the current npm first (missing $sdk)." >&2
    exit 1
fi
npm ci --include=dev --ignore-scripts
mkdir -p node_modules/@earendil-works
ln -s "$sdk" node_modules/@earendil-works/pi-coding-agent
set -- @earendil-works/pi-agent-core @earendil-works/pi-ai @earendil-works/pi-tui typebox
for package do
    ln -s "$sdk/node_modules/$package" "node_modules/$package"
done
node --input-type=module -e 'for (const name of process.argv.slice(1)) await import(name)' @earendil-works/pi-coding-agent "$@"
