# The default node, moved to the newest release of its major version, and npm's global packages.
# fnm comes from brew.
module node needs=fnm after=brew

node:update() {
    local current latest list
    local -a packages
    current=$(fnm exec --using=default node --version)
    latest=$(fnm list-remote --filter ${current%%.*} --latest)
    latest=${latest%% *} # drop the lts name: "v26.15.1 (Lithium)"
    [[ $latest == v<->.* ]] || { print -u2 "fnm lists no release of ${current%%.*}"; return 1 }

    if [[ $latest != $current ]]; then
        # global packages live inside the version, so they are installed again in the new one
        list=$(fnm exec --using=default npm ls -g --depth=0 --parseable)
        packages=(${${(M)${(f)list}:#*/lib/node_modules/*}##*/lib/node_modules/})
        packages=(${packages:#npm}) # node brings its own
        fnm install $latest
        (( $#packages == 0 )) || fnm exec --using=$latest npm install -g --ignore-scripts $packages
        fnm default $latest
        fnm uninstall $current
    fi
    fnm exec --using=default npm update -g
}
