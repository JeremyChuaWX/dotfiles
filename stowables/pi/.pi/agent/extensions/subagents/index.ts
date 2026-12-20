import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createActivityProvider } from "../lib/activity.ts";
import { Manager, seconds } from "./manager.ts";
import { profiles } from "./profiles.ts";
import type { Job, JobConfig, JobResult } from "./protocol.ts";
import { prepareResultMessage, renderResultMessage } from "./result-message.ts";
import { createRunner } from "./subagent.ts";
import { createJobWidget } from "./ui.ts";

const maxActive = Math.min(
    64,
    Math.max(1, Math.floor(Number(process.env.PI_SUBAGENT_MAX_ACTIVE) || 4)),
);
const content = (text: string) => [{ type: "text" as const, text }];

async function blocking(manager: Manager, config: JobConfig, signal?: AbortSignal) {
    const result = Promise.withResolvers<JobResult>();
    const { id } = manager.spawn(config, result.resolve);
    const abort = () => {
        result.reject(new Error(`[${id}] cancelled.`)); // Don't wait for a stuck runner.
        try {
            void manager.cancel([id]);
        } catch {
            /* Already finished. */
        }
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
        return await result.promise;
    } finally {
        signal?.removeEventListener("abort", abort);
    }
}

export default function subagents(pi: ExtensionAPI, deps = { createRunner }) {
    let current:
        | { manager: Manager; dir: string; jobs: Job[]; widget: ReturnType<typeof createJobWidget> }
        | undefined;
    // Created in the factory so the observe listener exists before any session_start.
    const activity = createActivityProvider(pi.events, "subagents", () =>
        (current?.jobs ?? []).map((job) => ({
            id: job.id,
            startedAt: job.startedAt ?? job.createdAt,
            label: `${job.id}${job.state === "queued" ? " (queued)" : ""}`,
        })),
    );
    function active() {
        if (!current) throw new Error("Subagents are not ready: no session has started.");
        return current;
    }
    const shutdown = () => {
        const previous = current;
        current = undefined;
        try {
            previous?.widget?.([]);
        } catch {
            /* A closed TUI must not prevent cancellation. */
        }
        return previous?.manager.shutdown();
    };
    const start = async (_event: unknown, ctx: ExtensionContext) => {
        await shutdown();
        const sessionId = ctx.sessionManager.getSessionId();
        const dir = join(tmpdir(), "pi-subagents", sessionId, randomUUID());
        const manager = new Manager({
            maxActive,
            maxQueued: 16,
            run: deps.createRunner(ctx, ({ provider, model, usage }) => {
                if (current?.manager === manager)
                    pi.appendUsage({ kind: "subagent", provider, model, usage });
            }),
            deliver(result) {
                const message = prepareResultMessage(result, dir);
                pi.sendMessage(
                    { customType: "subagent-result", ...message, display: true },
                    { deliverAs: "steer", triggerTurn: true },
                );
            },
            onChange(jobs) {
                if (current?.manager !== manager) return; // Ignore the replaced manager's snapshots.
                current.jobs = jobs;
                activity.set(sessionId, jobs.length > 0);
                current.widget?.(jobs);
            },
        });
        current = { manager, dir, jobs: [], widget: createJobWidget(ctx) };
        activity.start(sessionId);
    };
    pi.on("session_start", start);
    pi.on("session_tree", start);
    pi.on("session_shutdown", async () => {
        await shutdown();
        activity.dispose();
    });
    pi.registerMessageRenderer("subagent-result", renderResultMessage);

    for (const { config, blocking: wait, ...tool } of profiles) {
        pi.registerTool({
            ...tool,
            parameters: Type.Object({
                task: Type.String({
                    description: "Focused, self-contained task for the subagent.",
                }),
                cwd: Type.Optional(
                    Type.String({ description: "Working directory. Defaults to the current one." }),
                ),
            }),
            async execute(_id, { task, cwd }, signal, _update, ctx) {
                if (signal?.aborted) throw new Error("Subagent cancelled before start.");
                const { manager, dir } = active();
                const job = {
                    ...config,
                    profile: tool.name,
                    task,
                    cwd: resolve(ctx.cwd, cwd ?? "."),
                };
                if (!wait) {
                    const details = manager.spawn(job);
                    return {
                        content: content(
                            `Started ${details.id} (${details.state}). Its result will be injected when ready; do not wait or poll.`,
                        ),
                        details,
                    };
                }
                const result = await blocking(manager, job, signal);
                const message = prepareResultMessage(result, dir);
                if (result.status !== "completed") throw new Error(message.content);
                return { content: content(message.content), details: message.details };
            },
        });
    }
    pi.registerTool({
        name: "subagent_cancel",
        label: "Cancel Subagents",
        promptSnippet: "Cancel subagent jobs",
        description:
            "Cancel queued or running subagent jobs and return their final state. Cancelled background jobs emit no result message.",
        parameters: Type.Object({ ids: Type.Array(Type.String(), { minItems: 1, maxItems: 64 }) }),
        async execute(_id, { ids }) {
            const jobs = await active().manager.cancel(ids);
            return {
                content: content(jobs.map((j) => `[${j.id}] ${j.state}`).join("\n")),
                details: { jobs },
            };
        },
    });
    pi.registerTool({
        name: "subagent_list",
        label: "List Subagents",
        promptSnippet: "List active subagent jobs without waiting",
        description:
            "Return an immediate snapshot of queued and running subagent jobs. Never use this tool to wait or poll for completion.",
        promptGuidelines: [
            "Use subagent_list only for a requested status snapshot; never poll it while waiting for subagents.",
        ],
        parameters: Type.Object({}),
        async execute() {
            const jobs = active().manager.list();
            const lines = jobs.map(
                (j) =>
                    `[${j.id}] ${j.state} ${seconds(Date.now() - (j.startedAt ?? j.createdAt))}: ${j.task.slice(0, 80)}`,
            );
            return {
                content: content(lines.join("\n") || "No active subagent jobs."),
                details: { jobs },
            };
        },
    });
}
