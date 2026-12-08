# Linux home server (Fedora Asahi Remix Server on an M1 MacBook Pro)

Replaces `macos/homelab/`. Everything here was tested in a Fedora 45 VM running the Asahi
`kernel-16k` (16K pages, like the real install): reboots, lingering, Rex, Rho, the fantasy agent,
its Caddy and Chromium.

| Script | Where | What |
|---|---|---|
| `export-from-macos.sh` | macOS | Packs the bot (code, `.env`, `data/`), Rho, pi and Rex reference state into one archive. Secrets included: keep it on your own devices. |
| `onsite.sh` | Linux console, once | Network check, sshd, Tailscale with Tailscale SSH. After this, everything is remote. |
| `import.sh` | Linux | Unpacks the archive into `$HOME`. Starts nothing. |
| `setup.sh` | Linux, over SSH | `base power battery updates node fantasy rho rex routes`, each idempotent. |

## Runbook

**Before the visit (macOS, remote):**
1. `SEND_TO=<your-macbook> ./export-from-macos.sh`: a rehearsal, and a backup.
2. Make sure the nba-fantasy-agent checkout has the dnf-aware `deploy/linux/install.sh` (branch `fedora-installer`).

**Cutover day:**
1. macOS: stop the bot (`launchctl bootout gui/$(id -u)/com.nba-fantasy-agent.bot`), then
   `SEND_TO=<your-macbook> ./export-from-macos.sh` for the final copy.
2. macOS: disable the LaunchAgents and log Tailscale out (see the plan's Phase 4), so a later macOS
   boot for firmware updates can't bring the old bot back.
3. At the machine: run the Asahi installer (`curl https://alx.sh | sh`), choose Fedora Asahi Remix → Server, and finish the recoveryOS step.
4. First boot, at the console: create your user, then
   `curl -fsSL https://raw.githubusercontent.com/JeremyChuaWX/dotfiles/linux-homelab/linux/homelab/onsite.sh | bash`.
   Remove the old `server` node in the Tailscale admin console first, so the new one gets the name.
5. From your MacBook: `tailscale file cp homelab-export-*.tar.gz server:` then `ssh server`.
6. On the server:
   ```sh
   git clone https://github.com/JeremyChuaWX/dotfiles ~/.dotfiles && cd ~/.dotfiles && git checkout linux-homelab
   tailscale file get ~/ && linux/homelab/import.sh ~/homelab-export-*.tar.gz
   RHO_ALLOWED_LOGIN=<your tailscale login> linux/homelab/setup.sh
   systemctl --user start fantasy-bot && journalctl --user -u fantasy-bot -f
   ```

## Notes
- Fedora's own `kernel-16k` isn't in the Fedora 45 repos. The Asahi kernel comes from the `@asahi/kernel` COPR
  (enabled by default on Fedora Asahi Remix), and it also boots in a QEMU/HVF VM on an M1.
- Playwright's Chromium and Fedora's `chromium` both work with 16K pages. If one stops working, set
  `BROWSER_PATH=/usr/bin/chromium-browser` in the bot's `.env`.
- Rex: `rex server install` only enables socket activation, so `setup.sh` also enables `rex.service`.
  Otherwise the tailnet socket behind `:7297` stays missing after a reboot until a local `rex` command runs.
- Node's official arm64 build needs `libatomic`, which Fedora Server doesn't include by default.
- Rho refuses group- or world-readable state directories (`chmod 700`).
- Automatic updates are security-only and skip `kernel*`, `asahi-*`, `m1n1*`, `uboot-*`, `grub2-*` and `shim-*`.
  Update those by hand when you can get to the machine.
- Firmware updates: `sudo asahi-bless --set-boot-macos --next -y && sudo reboot` boots macOS once.
