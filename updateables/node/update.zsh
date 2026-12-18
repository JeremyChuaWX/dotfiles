# The default node, kept on the newest version (prereleases included), and npm's global packages.
# fnm comes from brew.
module node needs=fnm after=brew

node:update() {
    local current latest list
    local -a packages
    current=$(fnm exec --using=default node --version 2>/dev/null) || current= # a new machine has none yet
    latest=$(fnm list-remote --latest)
    latest=${latest%% *} # drop the lts name: "v26.15.1 (Lithium)"
    [[ $latest == v<->.* ]] || { print -u2 "fnm lists no node version"; return 1 }

    if [[ $latest != $current ]]; then
        if [[ -n $current ]]; then
            # global packages live inside the version, so they are installed again in the new one
            list=$(fnm exec --using=default npm ls -g --depth=0 --parseable)
            packages=(${${(M)${(f)list}:#*/lib/node_modules/*}##*/lib/node_modules/})
            packages=(${packages:#(npm|corepack)}) # what node itself bundles
        fi
        fnm install $latest
        (( $#packages == 0 )) || fnm exec --using=$latest npm install -g --ignore-scripts $packages
        fnm default $latest
        [[ -z $current ]] || fnm uninstall $current
    fi
    fnm exec --using=default npm update -g
}
