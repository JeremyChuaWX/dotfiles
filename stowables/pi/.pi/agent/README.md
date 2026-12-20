# Pi harness

`macos/setup.sh` installs global Pi, stows the runtime resources, and installs
development dependencies in this checkout with `npm run setup`.
`~/.pi/agent/node_modules` is not needed: Pi supplies its core packages to
extensions at runtime.

## Extensions

- `extensions/monitor/` — background scripts that push stdout events into Pi.
- [Subagents](extensions/subagents/README.md) — blocking read-only explorer, background worker,
  list and cancel. Only oversized answers create private output files.
- `extensions/web/` — standalone Codex search with bounded results and private output files.
- `extensions/statusline/` — single-line footer; subagent progress is a separate widget.
- `extensions/prompt-editor-reference.ts` — passes the latest reply to the Ctrl+G wrapper.

Tested with Pi 1.10.0. Use `/reload` after changing extensions, or restart Pi if the editor
configuration changes. Run the tests and typecheck after upgrading the global Pi SDK.

## Monitor

Ask Pi to start a monitor for sparse events, for example, “Run the build in the background and tell me only if it fails.” The script decides what counts as an event. This one checks an exit code, not a text pattern:

```js
monitor({
    description: "Build failures",
    command: 'npm run build >&2 || echo "Build failed with exit code $?"',
})
```

The tool returns an ID immediately. `monitor({ action: "list" })` shows active monitors;
`monitor({ action: "stop", id })` stops one. Don't poll. Each nonblank stdout line is
untrusted event data, not a user instruction. Flush stdout promptly. Pi hands each line immediately to its native queue,
including a final fragment at exit. It wakes an idle agent or steers at the next tool
boundary. Filter or aggregate in the script if needed. A silent successful exit sends nothing. Stderr is not sent
to the model; a failing script shows its exit status and a short diagnostic in Pi.

Run foreground scripts, not daemons. Stop, session changes, reload and shutdown cancel
the process group and discard undelivered output. Up to four monitors can run per
session, each for 600 seconds by default (`timeout` in seconds, up to 3600). A monitor
stops if a line exceeds 4096 characters or it sends 20 events. Avoid raw logs:
events can start billable turns and become part of the session transcript.

Monitor runs `/bin/bash` locally in Pi's working directory with Pi's OS privileges.
It requires the built-in `bash` tool to be active. It's a separate tool: policies
matching only `bash` do **not** intercept it. Apply those policies to `monitor` too
or disable the extension in restricted sessions.

## Compaction

Pi handles automatic compaction and `/compact` directly. No background summaries,
extra requests or custom thresholds. Existing checkpoints remain in their sessions.

For a prospective sample, launch `pi -e ~/.pi/agent/bin/compaction-stats.ts` and run
`/compact-stats` before leaving. The [observer](bin/compaction-stats.ts) keeps only
in-memory counters since session start or reload. No files, transcript entries,
network calls or background work. Normal Pi launches don't load it. It reports:

- Assistant message count and reported summary tokens for successful compactions.
- Counts and total time by trigger and outcome, from Pi's before-compact hook
  to completion. Failures before that hook count but add no time. This is not
  necessarily time you spent waiting.
- Cache reads and total input tokens for the last non-error, non-aborted assistant
  response before the latest success and the first one after it, when available.

Include sessions without compactions. Separately note actual interruptions, repeated
work or corrections after compaction. If pauses are rare, keep native. If context
loss is the problem, test recovery before changing when Pi compacts.

### Offline comparison

After setup, run `npm run experiment` here in a checkout containing commit `66ff2d3`.
The [fixture](bin/compaction.test.ts) loads the retired extension from that exact Git
revision into a temporary directory for comparison only. `npm test` doesn't need Git.
Both use an in-memory Pi session, synthetic files and a fake provider, never your
sessions, settings or API credentials.

1. **Scheduling:** compare native vs retired 65/80. Check for requests at an early
   stopping point, then continue through the threshold. The explicit comparison
   injects a 100 ms summary delay and 150 ms idle gap outside prompt timings.
2. **Representation:** replay 23 reads with a correction and an overwritten log.
   At Pi's cut compare native, appending only the newly summarized segment, and
   preserving user text plus tool-result pointers. Count split-turn calls too.
   Check whether evidence beyond Pi's summary truncation is recoverable by ID.

These are structural checks, not estimates of model accuracy, real latency or cost.
The two alternatives exist only in tests. For a model-backed trial, first repeat
native against itself on identical disposable tasks. Then vary one policy at a time:
compare the same pointers with and without lookup, score compliance with corrections,
patch tests and repeated actions, and count all requests including restores. Keep
model, effort, budgets and tool access fixed; rotate order and record cache usage.

## Optional observers

`extensions/lib/activity.ts` implements `pi.activity.observe`. Providers replay display-only
state to observers, then send replacements when `active` or `tasks` change. An absent
list clears that source's tasks. Project only public labels, IDs and start times; no
command, prompt or output. A passive monitor reports `active: false` even with tasks.
No observer is needed to run the tools, and no task list is built for an empty audience.

## Dependencies

Run these commands from this directory with the Node installation that owns your
global Pi. [Setup](bin/setup-dev.sh) runs `npm ci` for TypeScript and Node typings,
links the SDK and TypeBox from `npm root --global`, and checks that each imports.
If this is fnm's default Node, links follow its `default` alias across `update node`.
Other installations use the active global prefix directly. The lockfile does not pin
Pi itself. Rerun setup to switch to a different installation or after `npm ci`.

```sh
npm run setup
npm run typecheck
npm test
```

Bun 1.5 is only for development checks. `bun run check` runs `bun lint` and
`bun fmt --check`; `bun run format` applies the formatter. Pi, SDK setup,
typechecking and tests stay on Node. No Bun installation is needed to run Pi.

`bun run loc` formats code in place, then counts physical JS/TS lines in `extensions/`,
including comments and blank lines, excluding `*.test.*`. Count the editor wrapper
separately. For comparisons use the same Bun version (baseline: 1.5.0) and
[bunfig.toml](bunfig.toml) on both revisions; reformat the baseline if these change.

## Prompt editor

Ctrl+G uses Pi's `externalEditor` setting to invoke
`~/.pi/agent/bin/pi-prompt-editor-wrapper.mjs`, which launches `nvim` directly and
includes the last assistant reply as reference. Setup writes the absolute wrapper
path when creating `settings.json` (Pi does not expand `~` in editor commands).
Existing settings are preserved; set `externalEditor` to the absolute wrapper path
manually when migrating an existing installation.

The extension only exports `PI_PROMPT_EDITOR_LAST_ASSISTANT_FILE`; it never changes
`EDITOR` or `VISUAL`. Restart Pi after migrating the editor configuration.
