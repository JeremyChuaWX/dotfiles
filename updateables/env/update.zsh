# ~/.env is a local copy of the one in iCloud Drive, so that shells never read iCloud at startup.
# iCloud stays the source of truth: edit the file there, then run "update env" on each machine.
module env os=macos

env:update() {
    local src="$HOME/Library/Mobile Documents/com~apple~CloudDocs/.env" dest=$HOME/.env
    local timeout=${ENV_PULL_TIMEOUT:-30} tmp reader watchdog
    setopt local_options no_err_exit # failures are handled here, so that the temporary file is always removed
    [[ -d $src:h ]] || { print -u2 "iCloud Drive not found"; return 1 }
    [[ -e $src ]] || { print -u2 "$src not found"; return 1 }
    tmp=$(mktemp $dest.XXXXXX) || return # next to ~/.env so the final mv is atomic; mktemp makes it 0600
    {
        # reading blocks while iCloud downloads an evicted file, so give up after $timeout seconds
        cat -- $src >$tmp &
        reader=$!
        ( sleep $timeout && kill -9 $reader ) &>/dev/null &
        watchdog=$!
        wait $reader 2>/dev/null || { print -u2 "couldn't read $src within ${timeout}s"; return 1 }
        kill $watchdog 2>/dev/null

        if [[ -L $dest ]]; then
            print "replacing the ~/.env symlink with a local copy"
        elif [[ -f $dest ]] && cmp -s $tmp $dest; then
            print "~/.env is up to date"
            return 0
        elif [[ -f $dest ]]; then
            cp -p $dest $dest.bak && chmod 600 $dest.bak || return
            print "saved the previous ~/.env to ~/.env.bak"
        fi
        chmod 600 $tmp && mv -f $tmp $dest || return
        print "updated ~/.env"
    } always {
        rm -f $tmp
    }
}
