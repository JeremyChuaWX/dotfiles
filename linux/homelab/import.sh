#!/bin/bash
# Run on Linux: unpack an export-from-macos.sh archive into $HOME. Starts nothing.
#   tailscale file get ~/             # after: tailscale file cp homelab-export-*.tar.gz server:  (from your MacBook)
#   ./import.sh ~/homelab-export-*.tar.gz
# Then: ./setup.sh fantasy rho rex routes, and start the bot only once macOS's is off for good.
set -euo pipefail
ARCHIVE=${1:?usage: import.sh homelab-export-....tar.gz}
STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
tar -xzf "$ARCHIVE" -C "$STAGE"
if [ -f "$HOME/dev/nba-fantasy-agent/data/agent.db" ]; then
  echo "refusing: $HOME/dev/nba-fantasy-agent/data/agent.db exists (move it away to re-import)"; exit 1
fi
rsync -a "$STAGE/home/" "$HOME/"
mkdir -p "$HOME/migration"; rsync -a "$STAGE/reference/" "$HOME/migration/reference/"
# macOS-only settings in the bot's .env
env=$HOME/dev/nba-fantasy-agent/.env
grep -q '^LOGIN_HEADLESS=true' "$env" || { sed -i '/^LOGIN_HEADLESS=/d' "$env"; echo 'LOGIN_HEADLESS=true' >>"$env"; }
chmod 600 "$env"; chmod 700 "$HOME/.rho" "$HOME/.rho/bridges" "$HOME/.local/state/rho" 2>/dev/null || true
grep -n '/Users/' "$env" && echo "warning: macOS paths in $env (above): fix them" || true
echo "imported. Next: ~/linux/homelab/setup.sh fantasy rho rex routes"
