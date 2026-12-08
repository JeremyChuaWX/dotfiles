#!/bin/bash
# Run ONCE at the machine's console after Fedora Asahi Remix Server's first boot. It gets the
# machine onto the tailnet with Tailscale SSH, so everything after this happens remotely.
#
#   curl -fsSL https://raw.githubusercontent.com/JeremyChuaWX/dotfiles/linux-homelab/linux/homelab/onsite.sh | bash
#   ... | TS_AUTHKEY=tskey-auth-... bash      # skip the browser login (key from the admin console)
#   ... | TS_HOSTNAME=fedtest bash            # anything but the real server
set -euo pipefail
say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
[ "$(id -u)" -ne 0 ] || { echo "run as your normal user (it uses sudo)"; exit 1; }
HOST=${TS_HOSTNAME:-server}

say "network"
if ! getent hosts pkgs.tailscale.com >/dev/null; then
  echo "No internet. Plug in the USB-C Ethernet adapter, or join Wi-Fi:"
  echo "  nmcli device wifi list && nmcli device wifi connect '<SSID>' --ask"
  exit 1
fi

say "sshd (LAN fallback)"
sudo systemctl enable --now sshd

say "tailscale"
if ! command -v tailscale >/dev/null; then
  sudo dnf config-manager addrepo --overwrite --from-repofile=https://pkgs.tailscale.com/stable/fedora/tailscale.repo
  sudo dnf install -y tailscale
fi
sudo systemctl enable --now tailscaled
sudo tailscale set --operator="$USER"   # lets your user run tailscale serve/funnel without sudo
args=(--ssh --hostname="$HOST")
[ -z "${TS_AUTHKEY:-}" ] || args+=(--auth-key="$TS_AUTHKEY")
tailscale up "${args[@]}"

say "done: $(tailscale ip -4) as $HOST. Leave the machine; continue over: ssh $USER@$HOST"
