#!/bin/bash
# Run on macOS: pack everything the Linux side needs into one archive (secrets included, so keep it
# on your own devices). Safe to run while the services run: SQLite is copied with .backup.
#
#   ./export-from-macos.sh [OUT_DIR]            default ~/migration/out
#   SEND_TO=<your-macbook> ./export-from-macos.sh   also Taildrop it there
#
# For the real cutover, stop the bot first so nothing changes after the copy:
#   launchctl bootout gui/$(id -u)/com.nba-fantasy-agent.bot
# Skipped: data/backups (old DB backups; they stay on the macOS volume), .venv, node_modules.
set -euo pipefail
OUT=${1:-$HOME/migration/out}
FANTASY=$HOME/dev/nba-fantasy-agent
STAMP=$(date +%Y%m%d-%H%M)
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$OUT" "$STAGE/home/dev"

echo "==> nba-fantasy-agent (code, .env, data/)"
rsync -a --exclude .venv --exclude node_modules --exclude data/backups \
  --exclude 'data/agent.db' --exclude 'data/agent.db-wal' --exclude 'data/agent.db-shm' \
  "$FANTASY/" "$STAGE/home/dev/nba-fantasy-agent/"
sqlite3 "$FANTASY/data/agent.db" ".backup '$STAGE/home/dev/nba-fantasy-agent/data/agent.db'"
sqlite3 "$STAGE/home/dev/nba-fantasy-agent/data/agent.db" "PRAGMA integrity_check;" | grep -qx ok

echo "==> rho (deployed tree, state, bridges), pi"
mkdir -p "$STAGE/home/.local/share" "$STAGE/home/.local/state"
rsync -a --exclude node_modules "$HOME/.local/share/rho/" "$STAGE/home/.local/share/rho/"
[ ! -d "$HOME/.local/state/rho" ] || rsync -a "$HOME/.local/state/rho/" "$STAGE/home/.local/state/rho/"
[ ! -d "$HOME/.rho" ] || rsync -a "$HOME/.rho/" "$STAGE/home/.rho/"
[ ! -d "$HOME/.pi" ] || rsync -a "$HOME/.pi/" "$STAGE/home/.pi/"

echo "==> rex (macOS state, for reference only: import.sh doesn't restore it)"
mkdir -p "$STAGE/reference"
[ ! -d "$HOME/Library/Application Support/rex" ] || rsync -a --exclude "*.sock" "$HOME/Library/Application Support/rex/" "$STAGE/reference/rex-macos/"
if [ -d "$HOME/.config/rex" ]; then mkdir -p "$STAGE/home/.config"; rsync -a "$HOME/.config/rex/" "$STAGE/home/.config/rex/"; fi
tailscale serve status >"$STAGE/reference/tailscale-serve-status.txt" 2>&1 || true

ARCHIVE=$OUT/homelab-export-$STAMP.tar.gz
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$ARCHIVE" -C "$STAGE" .
chmod 600 "$ARCHIVE"
echo "==> $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"
if [ -n "${SEND_TO:-}" ]; then tailscale file cp "$ARCHIVE" "$SEND_TO:" && echo "==> sent to $SEND_TO (Downloads)"; fi
