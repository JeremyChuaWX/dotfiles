#!/bin/bash
# Turn a fresh Fedora Asahi Remix Server into the home server. Run over SSH, after onsite.sh, as your
# normal user (it uses sudo). Every step is idempotent; run all or name the ones you want:
#
#   ./setup.sh                 all steps, in order
#   ./setup.sh base power ...  just these
#
# Steps:
#   base      packages (git, tmux, caddy, chromium, ...), removes Fedora's unrelated "Rex" package
#   power     never sleep: lid ignored on any power source, sleep targets masked
#   battery   80% charge limit at every boot (Apple Silicon only; skipped elsewhere)
#   updates   automatic security updates; kernel and boot chain excluded (do those by hand)
#   node      fnm + Node 26 + pnpm + pi, for Rho
#   fantasy   NBA fantasy agent + its Caddy (needs ~/dev/nba-fantasy-agent with .env and data/ restored)
#   rho       Rho server user unit (needs ~/.local/share/rho, ~/.rho, ~/.local/state/rho restored)
#   rex       Rex server: package + rex server install + the tailnet-serve socket
#   routes    Tailscale Serve/Funnel: / → Rho, :7297 → Rex, :8443 (Funnel) → fantasy Caddy
#
# Env: RHO_ALLOWED_LOGIN (required for rho), NODE_MAJOR (default 26)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
[ "$(id -u)" -ne 0 ] || { echo "run as your normal user (it uses sudo)"; exit 1; }
NODE_MAJOR=${NODE_MAJOR:-26}
FNM_DIR=$HOME/.local/share/fnm

step_base() {
  say "base packages"
  if rpm -q Rex >/dev/null 2>&1; then sudo dnf remove -y Rex; fi   # owns /usr/bin/rex, unrelated to Rex
  sudo dnf install -y git tmux sqlite jq rsync stow htop unzip libatomic caddy chromium firewalld
  sudo systemctl enable --now firewalld
  sudo systemctl disable --now caddy 2>/dev/null || true             # the bot's Caddy is a user unit
  [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" = yes ] || sudo loginctl enable-linger "$USER"
  echo "page size: $(getconf PAGESIZE)  kernel: $(uname -r)"
}

step_power() {
  say "power: never sleep"
  sudo install -Dm644 "$HERE/files/logind-homelab.conf" /etc/systemd/logind.conf.d/50-homelab.conf
  sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target suspend-then-hibernate.target
  sudo systemctl restart systemd-logind
}

step_battery() {
  local f=/sys/class/power_supply/macsmc-battery/charge_control_end_threshold
  if [ ! -e "$f" ]; then warn "no $f (not Apple Silicon?): skipping"; return; fi
  say "battery: 80% charge limit at every boot"
  sudo tee /etc/systemd/system/homelab-charge-limit.service >/dev/null <<UNIT
[Unit]
Description=Limit battery charging to 80% (laptop as server)
After=sysinit.target

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'echo 80 > $f'

[Install]
WantedBy=multi-user.target
UNIT
  sudo systemctl daemon-reload
  sudo systemctl enable --now homelab-charge-limit.service
  echo "threshold: $(cat "$f")"
}

step_updates() {
  say "automatic security updates (kernel/boot chain excluded)"
  sudo dnf install -y dnf5-plugin-automatic
  sudo install -Dm644 "$HERE/files/automatic.conf" /etc/dnf/automatic.conf
  sudo systemctl enable --now dnf5-automatic.timer
}

step_node() {
  say "Node $NODE_MAJOR (fnm), pnpm, pi"
  if [ ! -x "$FNM_DIR/fnm" ]; then
    curl -fsSL https://fnm.vercel.app/install | bash -s -- --install-dir "$FNM_DIR" --skip-shell
  fi
  export PATH=$FNM_DIR:$PATH
  eval "$(fnm env --shell bash)"
  fnm install "$NODE_MAJOR" && fnm default "$NODE_MAJOR"
  fnm use "$NODE_MAJOR" >/dev/null
  corepack enable pnpm 2>/dev/null || npm install -g pnpm
  command -v pi >/dev/null || npm install -g @earendil-works/pi-coding-agent
  node --version; pnpm --version; pi --version || true
  grep -q 'fnm env' ~/.bashrc 2>/dev/null || printf '\nexport PATH=%s:$PATH\neval "$(fnm env --use-on-cd --shell bash)"\n' "$FNM_DIR" >>~/.bashrc
}

node_bin() { echo "$FNM_DIR/aliases/default/bin/node"; }

step_fantasy() {
  local repo=$HOME/dev/nba-fantasy-agent
  [ -f "$repo/.env" ] || { warn "no $repo/.env: clone the repo and restore .env + data/ first (deploy/README.md §3)"; return 1; }
  command -v uv >/dev/null || [ -x ~/.local/bin/uv ] || curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH=$HOME/.local/bin:$PATH
  say "fantasy agent (enabled, not started: start it only once the macOS bot is off)"
  "$repo/deploy/linux/install.sh"
  say "fantasy Caddy"
  "$repo/deploy/linux/install.sh" --caddy
}

step_rho() {
  local dir=$HOME/.local/share/rho
  [ -n "${RHO_ALLOWED_LOGIN:-}" ] || { warn "set RHO_ALLOWED_LOGIN (your Tailscale login)"; return 1; }
  [ -f "$dir/package.json" ] || { warn "no $dir: copy the deployed tree (or build from ~/dev/rho) first"; return 1; }
  [ -x "$(node_bin)" ] || step_node
  export PATH=$(dirname "$(node_bin)"):$PATH
  say "rho: dependencies for this platform"
  (cd "$dir" && rm -rf node_modules packages/*/node_modules && CI=1 pnpm install --frozen-lockfile)
  mkdir -p ~/.rho/bridges ~/.local/state/rho/logs ~/.config/systemd/user
  chmod 700 ~/.rho ~/.rho/bridges ~/.local/state/rho   # rho refuses group/world-readable dirs
  sed -e "s|@NODE@|$(node_bin)|" -e "s|@NODE_DIR@|$(dirname "$(node_bin)")|" \
      -e "s|@RHO_ALLOWED_LOGIN@|$RHO_ALLOWED_LOGIN|" "$HERE/files/rho.service" >~/.config/systemd/user/rho.service
  systemctl --user daemon-reload
  systemctl --user enable rho.service
  systemctl --user restart rho.service
  sleep 3; systemctl --user --no-pager --lines=5 status rho.service || true
}

step_rex() {
  say "rex"
  if rpm -q Rex >/dev/null 2>&1; then sudo dnf remove -y Rex; fi
  if ! rpm -q rex >/dev/null 2>&1; then curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh; fi
  rex version
  rex server install
  # Same endpoint as on macOS: a socket that Tailscale Serve publishes on :7297 (tailnet only).
  mkdir -p ~/.rex ~/.config/systemd/user/rex.service.d
  local exec; exec=$(systemctl --user show rex.service -p ExecStart --value | sed -n 's/.*argv\[\]=\([^;]*\);.*/\1/p' | sed 's/ *$//')
  [ -n "$exec" ] || { warn "couldn't read rex.service's ExecStart; add --extra-listen by hand: systemctl --user edit rex.service"; return 1; }
  case $exec in *tailnet-serve*) exec=$(echo "$exec" | sed 's| --extra-listen tailnet-serve://[^ ]*||') ;; esac
  cat >~/.config/systemd/user/rex.service.d/50-tailnet-serve.conf <<CONF
[Service]
ExecStart=
ExecStart=$exec --extra-listen tailnet-serve://%h/.rex/serve.sock
CONF
  systemctl --user daemon-reload
  # Socket activation alone would leave :7297 dark after a reboot until a local rex command ran.
  systemctl --user enable rex.service
  systemctl --user restart rex.service
  rex server status || true
}

step_routes() {
  say "Tailscale Serve/Funnel"
  tailscale status >/dev/null 2>&1 || { warn "tailscale isn't up: run onsite.sh first"; return 1; }
  local port; port=$(sed -n 's/^CADDY_PORT=//p' ~/dev/nba-fantasy-agent/.env 2>/dev/null | tail -1); port=${port:-8091}
  tailscale serve --bg --https=443 http://127.0.0.1:3000
  tailscale serve --bg --https=7297 "unix:$HOME/.rex/serve.sock"
  tailscale funnel --bg --https=8443 "http://127.0.0.1:$port"
  tailscale serve status
}

all=(base power battery updates node fantasy rho rex routes)
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=("${all[@]}")
for s in "${steps[@]}"; do
  declare -F "step_$s" >/dev/null || { echo "unknown step: $s (one of: ${all[*]})"; exit 1; }
  "step_$s"
done
say "done: ${steps[*]}"
