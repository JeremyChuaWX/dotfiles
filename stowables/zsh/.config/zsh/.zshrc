# Interactive shells. The environment is in ~/.zshenv; ./install-plugins fetches the plugins.
# Only what the first prompt needs runs up front: completion and the plugins load
# once that prompt is on screen (see zsh-plugins).

setopt autocd extendedglob menucomplete interactivecomments nobeep
setopt sharehistory histignorespace histignorealldups histsavenodups histfindnodups
setopt combiningchars; disable log  # the two useful lines of /etc/zshrc, which .zshenv skips
HISTFILE=$ZDOTDIR/.zsh_history HISTSIZE=1000000 SAVEHIST=1000000
zle_highlight=(paste:none)
[[ -t 0 ]] && stty stop undef  # ctrl-s must not freeze the terminal
(( $+commands[fnm] )) && eval "$(fnm env --shell zsh)"  # this shell's own node version, for fnm use here and in what it starts

source $ZDOTDIR/zsh-keymaps
source $ZDOTDIR/zsh-prompt
source $ZDOTDIR/zsh-completion
source $ZDOTDIR/zsh-plugins
source $ZDOTDIR/zsh-functions
source $ZDOTDIR/zsh-aliases

[[ -f ~/.env ]] && { set -a; source ~/.env; set +a }  # secrets, kept out of this repo
[[ -n $REX_BIN_DIR ]] && path=($REX_BIN_DIR $path)   # rex terminals: the server's own cli first (keep last)
