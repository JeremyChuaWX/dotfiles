# Dotfiles

macOS dotfiles managed with Homebrew and GNU Stow.

## Setup

```sh
git clone <repo> ~/.dotfiles
cd ~/.dotfiles
./macos/setup.sh
```

Dotfiles are installed from `stowables/` via `stowables/setup.sh`.

## Updating

```sh
update            # pull the dotfiles, then update everything
update zsh nvim   # only these modules
update --list     # the modules in the order they run, and any skipped on this machine
```

Each thing that updates is a module: a directory with an `update.zsh`, under `stowables/` when it also has
config to stow and under `updateables/` when it does not. `update --help` describes the format.

Pi is the sole AI harness. Its static configuration is managed from `stowables/pi/.pi/agent/`; mutable runtime files remain local to `~/.pi/agent/`. Global skills are not managed by these dotfiles.
