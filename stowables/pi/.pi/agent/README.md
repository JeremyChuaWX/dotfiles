# Pi harness

`macos/setup.sh` installs global Pi, stows the runtime resources, and installs
development dependencies in this checkout with `npm run setup`.
`~/.pi/agent/node_modules` is not needed: Pi supplies its core packages to
extensions at runtime.

## Extensions

- `extensions/async-compaction/` — prepare a checkpoint while work continues.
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

## Background compaction

With Pi's automatic compaction enabled and enough headroom, the first completed turn
between 65% and 80% context starts one speculative summary on the selected model. This
can cost an extra model request even if you leave the session. Pi records the reported
usage separately (`async_compaction`). The request has a three-minute timeout.

At 80% or later, a turn boundary can adopt a ready checkpoint. The estimate includes
all tool results from that turn, so a large batch can trigger adoption before Pi's
native threshold check. Only candidate turns request a full boundary preview.
The checkpoint keeps recent history plus everything appended since preparation.
Pi appends read and modified file lists from the summarized tool calls and prior
checkpoint, even when the model leaves paths out of its summary.
Tree, model, context or settings changes can invalidate it. Nothing waits for it:
if missing or invalid, Pi's normal compaction remains in charge. `/compact` always
uses Pi's normal path. Disable this extension to keep only native compaction;
disabling automatic compaction also prevents speculation.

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
