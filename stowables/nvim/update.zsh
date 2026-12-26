# Neovim (the nightly build, through bob), its plugins, the tools mason installs and the tree-sitter parsers.
# bob, git, python3 and tree-sitter come from brew. Mason installs half of its tools with npm, and the
# parsers are compiled with cc.
module nvim needs=bob,nvim,git,python3,npm,tree-sitter,cc after=brew,node

nvim_headless() { # run commands in a headless nvim, showing what it printed only if it failed
    local log=$(mktemp)
    nvim --headless "$@" +qa &>$log || { cat $log >&2; rm -f $log; return 1 }
    rm -f $log
}

nvim_lock_changes() { # the plugins whose commit differs between HEAD and lock file $1: name, old, new, change
    python3 - $1 "$(git rev-parse --show-prefix)$1" <<'PY'
import json
import subprocess
import sys

lock_file = sys.argv[1]
repo_lock_file = sys.argv[2]

old_text = subprocess.check_output(["git", "show", f"HEAD:{repo_lock_file}"], text=True)
with open(lock_file, encoding="utf-8") as f:
    new_text = f.read()

old = json.loads(old_text)
new = json.loads(new_text)

for name in sorted(set(old) | set(new)):
    old_hash = old.get(name, {}).get("commit", "")
    new_hash = new.get(name, {}).get("commit", "")
    if old_hash == new_hash:
        continue
    if name not in old:
        status = "added"
    elif name not in new:
        status = "removed"
    else:
        status = "updated"
    print(f"{name}\t{old_hash}\t{new_hash}\t{status}")
PY
}

nvim_push_lock() { # push the lock commits, so that the other machines start from them, unless other work is unpushed too
    [[ -n $(git log --format=%h @{u}..HEAD) ]] || return 0
    if [[ -n $(git log --format=%h @{u}..HEAD -- :/ ':(exclude)lazy-lock.json') ]]; then
        print "not pushing the lock: other commits are unpushed"
    else
        git push || print "push failed: the next update will retry"
    fi
}

nvim:update() {
    local lock=lazy-lock.json lazy name old new change
    cd .config/nvim

    bob update nightly
    print "updating plugins"
    nvim_headless '+Lazy! sync'
    print "updating mason tools"
    nvim_headless +MasonToolsUpdateSync
    print "updating tree-sitter parsers"
    nvim_headless '+TSUpdate!' '+lua local installer = require("tree-sitter-manager.installer"); local completed = vim.wait(600000, function() return vim.tbl_isempty(installer.installing) end, 100); local failed = {}; for lang, status in pairs(installer.status) do if status.ok == false then failed[#failed + 1] = lang .. ": " .. (status.error or "unknown error") end end; if not completed or #failed > 0 then local message = not completed and "Timed out while updating Tree-sitter parsers" or ("Tree-sitter parser update failed:\n" .. table.concat(failed, "\n")); vim.api.nvim_echo({ { message, "ErrorMsg" } }, true, { err = true }); vim.cmd("cquit 1") end'

    if git diff --quiet HEAD -- $lock; then
        print "no plugin changes"
        nvim_push_lock # an earlier push may have failed
        return 0
    fi
    lazy=$(nvim --headless -E -u NONE '+lua print(vim.fn.stdpath("data"))' +q 2>&1)/lazy
    nvim_lock_changes $lock | while IFS=$'\t' read -r name old new change; do
        case $change in
            (added) print -P "%B${name}%b (new) -> ${new[1,7]}" ;;
            (removed) print -P "%B${name}%b ${old[1,7]} -> (removed)" ;;
            (*) print -P "%B${name}%b ${old[1,7]} -> ${new[1,7]}" ;;
        esac
        if [[ $change == updated && -d $lazy/$name ]]; then
            git -C $lazy/$name log --oneline --no-decorate --color=always $old..$new 2>/dev/null | sed 's/^/    /' || true
        fi
    done
    git commit --only -m "chore: update lazy lock" -- $lock # only the lock file, whatever else is staged
    nvim_push_lock
}
