# Environment for every zsh: scripts, zsh -c, login and interactive shells alike.
# ZDOTDIR is not exported, so child shells read this file too. Nothing here forks.

ZDOTDIR=~/.config/zsh
setopt no_global_rcs  # /etc/zprofile and /etc/zshrc cost 6 ms a shell; what we need from them is inlined here and in .zshrc

export LANG=${LANG:-C.UTF-8}
export XDG_CONFIG_HOME=~/.config XDG_DATA_HOME=~/.local/share XDG_CACHE_HOME=~/.cache
export FNM_DIR=$XDG_DATA_HOME/fnm  # stated for macos/setup.sh to match: it runs before XDG_DATA_HOME is set, when fnm would pick ~/Library/Application Support/fnm
export HOMEBREW_PREFIX=/opt/homebrew HOMEBREW_CELLAR=/opt/homebrew/Cellar HOMEBREW_REPOSITORY=/opt/homebrew
export INFOPATH=/opt/homebrew/share/info:
export EDITOR=nvim CLICOLOR=1 LSCOLORS=gxBxhxDxfxhxhxhxhxcxcx LESSOPEN='|~/.lessfilter %s'
export FZF_DEFAULT_OPTS="
--wrap --reverse --cycle --height=70% --border=none --scroll-off=5 --info=hidden --preview-window='60%'
--bind='ctrl-f:preview-down' --bind='ctrl-b:preview-up' --bind='ctrl-a:select-all' --bind='ctrl-t:toggle-all'
--bind='alt-p:change-preview-window(top,90%,wrap|60%,nowrap)'"

typeset -U path
path=(
  "$FNM_DIR/aliases/default/bin"  # node and npm's global binaries; `fnm default` switches version
  ~/.local/bin
  ~/.local/share/bob/nvim-bin  # neovim, managed by bob
  ~/go/bin
  ~/.cargo/bin
  /opt/homebrew/{bin,sbin}
  $path
  ~/.orbstack/bin
)
() { local f; for f; do path+=(${(f)"$(<$f)"}); done } /etc/paths /etc/paths.d/*(N)  # what path_helper would add
