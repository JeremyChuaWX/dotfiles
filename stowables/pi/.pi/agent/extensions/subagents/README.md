# Subagents

Each `profiles/*.md` file defines one agent. YAML frontmatter sets the tool name, model,
thinking level, permissions and blocking mode. The Markdown body is the child’s system prompt.
To add an agent, copy a profile, change its `name` and settings, edit the prompt, then run
`/reload`. Pi loads all Markdown files in this directory without schema validation.

| Profile | `blocking` | Result delivery |
| --- | --- | --- |
| Explorer | `true` | The tool waits and returns the investigation's findings directly. |
| Worker | `false` | The tool returns a job ID immediately; a `subagent-result` message delivers the eventual findings. |

Both modes share one FIFO queue (4 active by default, `PI_SUBAGENT_MAX_ACTIVE` from 1 to 64,
16 queued). A job waiting for a slot expires after 10 minutes, even if all active children ignore
abort. Once admitted, each child has a fresh 10-minute inactivity timeout and a 60-minute hard limit.
Cancellation and timeouts settle the caller immediately. A stopping child holds its slot
until it actually exits; late results are discarded. The TUI widget and its elapsed-time clock
exist only while jobs are queued or running. Pi records each child assistant message's
usage in the parent session via `pi.appendUsage()`.

Only a normal stop with nonempty final text is a success. Errors and token limits never fall
back to an earlier progress message. Any text on a failed final reply is marked partial.
Pi receives a preview of up to 16,384 UTF-16 code units plus metadata; the full final text is
saved in a private temporary file, not the child's entire conversation or tool history.

## Blocking calls

The parent turn stays active until the child completes. Pi cannot make its next
model request before receiving the tool result. Steering remains queued for Pi's
next safe processing point. Aborting the parent tool cancels its queued/running
child and releases the wait; failures and timeouts become tool errors.

Tool results use Pi's built-in renderer: a 10-line preview with Ctrl-O
(`app.tools.expand`) to expand/collapse longer output. No custom tool renderer is
registered. This only changes presentation, not the model-facing result.

No separate completion message is injected. Independent tool calls can still run
concurrently under Pi's tool execution policy and the manager's concurrency limit.

## Background calls

The parent may finish its turn while the child continues. Results are injected
through Pi's normal extension message API and trigger a new turn when idle.
Only these background completion messages use a custom renderer, showing a compact
summary or expanded findings according to Pi's built-in Ctrl-O state. Pi's default
custom-message renderer does not collapse its content.
The parent tool's abort signal does not own an already-launched background job.
Use `subagent_cancel` for explicit cancellation; cancelled background jobs do not
inject results. Session shutdown/reload cancels both kinds and suppresses late
background delivery. `subagent_list` remains a snapshot tool, not a polling/wait tool.

This uses ordinary Pi tools and extension messages, with no native async provider adapter.

## Activity

The widget and optional activity provider use the same job snapshot. Only IDs, labels
and start times go to activity observers, never the job's prompt or directory.
The provider in `../lib/activity.ts` knows nothing about who listens: observers
register themselves, so integrations (e.g. a remote-control bridge) keep their own
code in their own packages.

An observer emits on `pi.activity.observe` from its `session_start` (or later):

```ts
{ onActivity(update: { source: string; sessionId: string; active: boolean }): void; signal: AbortSignal }
```

The provider listens from the extension factory, so it is always registered before
any `session_start`, whatever the load order. It calls `onActivity` with its current
state immediately and again on every transition, until `signal` aborts. Updates
carry the provider's `sessionId`; observers drop any that are not their own
session's. A throwing observer is isolated from the provider and other observers.

`active` is `true` while any job is queued or running and stays `true` through the
result handoff; the manager emits its job snapshot only after delivery, so activity
clears exactly when every outstanding job has settled — including cancellations,
failures, and timeouts. Each session start reports a fresh inactive state and
ignores snapshots from the replaced manager, so old jobs are never relabeled onto
the new session. Observers are dropped on `session_shutdown`; a reloaded extension
instance listens again from its factory.
