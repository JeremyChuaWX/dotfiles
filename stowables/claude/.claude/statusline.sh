#!/bin/bash
# Claude Code status line: directory | branch | context tokens | model effort
# Claude Code pipes the session's status JSON to stdin on every update.

# jq prints the working directory, then the rest of the line. It drops control characters, so
# that no field can span lines or send the terminal an escape sequence.
{ IFS= read -r cwd; IFS= read -r rest; } < <(jq -r '
    def clean: gsub("\\p{Cc}"; "");
    def scaled($unit; $suffix): # one decimal place: 12345 | scaled(1000; "k") is "12.3k"
        . * 10 / $unit | round | "\(. / 10 | floor).\(. % 10)\($suffix)";
    (.workspace.current_dir // .cwd // "" | clean),
    ([
        (.context_window.total_input_tokens // 0 # what the context holds now, cache included
            | if . >= 999950 then scaled(1000000; "M") # from here the k form would read 1000.0k
              elif . == 0 or . >= 1000 then scaled(1000; "k")
              else tostring end),
        ([.model.id // .model.display_name // "no-model", .effort.level // empty] | join(" ") | clean)
    ] | join(" | "))
' 2>/dev/null)
[ -n "$rest" ] || exit 0 # not the JSON we expect: show nothing

cwd=${cwd:-$PWD}
case $cwd in
    "$HOME") dir='~' ;;
    "$HOME"/*) dir="~${cwd#"$HOME"}" ;;
    *) dir=$cwd ;;
esac
# No branch outside a repository or on a detached HEAD. git keeps ASCII control characters out
# of a branch name but not U+0080 to U+009F, which UTF-8 writes as 0xC2 and one more byte.
branch=$(git -C "$cwd" symbolic-ref --quiet --short HEAD 2>/dev/null)
LC_ALL=C branch=${branch//$'\xc2'[$'\x80'-$'\x9f']/}
printf '\033[2m%s\033[0m\n' "$dir | ${branch:+$branch | }$rest"
