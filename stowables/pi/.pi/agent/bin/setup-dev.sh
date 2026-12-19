#!/bin/sh
set -eu

# Pi provides these packages at runtime. Tests must resolve the same installation.
sdk="$(npm root --global)/@earendil-works/pi-coding-agent"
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
