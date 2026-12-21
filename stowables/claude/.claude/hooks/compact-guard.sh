#!/bin/bash
# Defer Claude Code auto-compaction until a turn boundary.
#
#   PostToolBatch    -> busy    (tool calls ran, the turn goes on; once per model request,
#                               and unlike PostToolUse also when the calls failed)
#   UserPromptSubmit -> prompt  (idle if a new turn is starting; a background agent reporting
#                               back mid-turn fires this too, with the running turn's prompt id)
#   Stop, SessionEnd -> idle    (turn or session finished)
#   PreCompact(auto) -> check   (block while busy)
#
# Hooks that fire inside a subagent carry this session's id as well, and an agent id: they are
# ignored, so a subagent neither makes the conversation busy nor has its own compactions deferred.
#
# Safety valve: if the last recorded context size is already >= the ceiling,
# compaction is allowed even mid-turn, because blocking the recovery
# compaction at the hard limit makes the request fail.
#
# Env: COMPACT_GUARD_CEILING (tokens, default 175000)
#      COMPACT_GUARD_LOG     (path; append a debug line per call when set)

# busy runs before every model request that follows tool calls, so it forks nothing: the hook
# input begins {"session_id":"<uuid>" and the other common fields, which fit in 1024 bytes unless
# the working directory, which the transcript path repeats, is very long. Only check parses the rest.
IFS= read -r -n 1024 head
[[ $head == *',"hook_event_name":'* ]] || { IFS= read -r -n 3072 more; head+=$more; }
re='^\{"session_id":"([A-Za-z0-9_-]+)"'
if [[ ! $head =~ $re ]]; then
  echo "compact-guard: the hook input does not begin with a session id" >&2
  exit 1
fi
sid=${BASH_REMATCH[1]}
common=${head%%,\"hook_event_name\":*} # a quote inside a JSON string is escaped, so these are keys
re=',"prompt_id":"([A-Za-z0-9-]+)"'
[[ $common =~ $re ]]
turn=${BASH_REMATCH[1]} # empty when the input has no prompt id
state="${TMPDIR:-/tmp}/claude-compact-guard-$sid"
ceiling="${COMPACT_GUARD_CEILING:-175000}"

log() { [ -z "$COMPACT_GUARD_LOG" ] || echo "$(date +%T) $sid $*" >>"$COMPACT_GUARD_LOG"; }

if [[ $common == *',"agent_id":"'* ]]; then
  log "$1: in a subagent -> ignore"
  exec cat >/dev/null
fi

# The size of the last request plus the reply to it: a lower bound on what the next request
# carries, as the tool results since then are not counted. Reads the transcript backwards
# (tail -r is BSD) to the newest reply that has a count: the commands a script runs inside a
# REPL call are logged as replies without one. Prints nothing when no reply has a count.
context_tokens() {
  tail -r "$(jq -r '.transcript_path // empty' <<<"$head$(cat)")" 2>/dev/null |
    jq -nR 'first(inputs | fromjson? | select(.type == "assistant") | .message.usage
      | [.input_tokens, .cache_read_input_tokens, .cache_creation_input_tokens, .output_tokens]
      | add | select(. > 0))' 2>/dev/null
}

case "$1" in
  busy) printf '%s\n' "$turn" >"$state"; log busy ;;
  idle) rm -f "$state"; log idle ;;
  prompt)
    read -r was 2>/dev/null <"$state" || was=
    if [ -n "$turn" ] && [ "$was" = "$turn" ]; then
      log "prompt: this turn is already running -> still busy"
    else
      rm -f "$state"; log "prompt: new turn -> idle"
    fi
    ;;
  check)
    if [ ! -f "$state" ]; then
      log "check: idle -> allow"
    elif tokens=$(context_tokens); [ "${tokens:-0}" -ge "$ceiling" ]; then
      log "check: busy, $tokens >= $ceiling -> allow (safety valve)"
    else
      log "check: busy, ${tokens:-unknown} tokens -> block"
      echo "compact-guard: mid-turn, deferring auto-compact to next turn" >&2
      exit 2
    fi
    ;;
  *) echo "compact-guard: unknown mode '$1'" >&2; exit 1 ;;
esac
exec cat >/dev/null # Claude Code reports a hook that exits with input unread
