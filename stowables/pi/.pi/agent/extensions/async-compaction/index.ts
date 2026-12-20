import {
    calculateContextTokens,
    compact,
    DEFAULT_COMPACTION_SETTINGS,
    estimateTokens,
    type CompactionEntryDraft,
    type ExtensionAPI,
    type ExtensionContext,
    type FileOperations,
    type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { createActivityProvider } from "../lib/activity.ts";

const PREPARE = 0.65;
const ADOPT = 0.8;

// Pi's public compact() formats and deduplicates these sets. Collect from projected
// messages only, including nested tool calls and the preceding checkpoint's file lists.
function files(history: Parameters<typeof compact>[0]["messagesToSummarize"], details: unknown) {
    const ops: FileOperations = { read: new Set(), written: new Set(), edited: new Set() };
    const previous = details as { readFiles?: unknown; modifiedFiles?: unknown } | undefined;
    function restore(paths: unknown, into: Set<string>) {
        if (Array.isArray(paths))
            for (const path of paths) if (typeof path === "string" && path) into.add(path);
    }
    restore(previous?.readFiles, ops.read);
    restore(previous?.modifiedFiles, ops.edited);
    for (const message of history) {
        const calls =
            message.role === "assistant"
                ? message.content.filter((c) => c.type === "toolCall")
                : message.role === "toolResult"
                  ? message.nestedCalls?.calls
                  : undefined;
        for (const call of calls ?? []) {
            const path = call.arguments?.path;
            if (typeof path !== "string" || !path) continue;
            if (call.name === "read") ops.read.add(path);
            if (call.name === "write") ops.written.add(path);
            if (call.name === "edit") ops.edited.add(path);
        }
    }
    return ops;
}

function prefix({ context }: TurnEndEvent, keep: number) {
    const entries = context.contextEntries;
    let recent = 0;
    for (let i = entries.length - 1; i > 0; i--) {
        const { messages, sourceEntry } = entries[i];
        for (const message of messages) recent += estimateTokens(message);
        const role = messages[0]?.role;
        // Keep a whole call/result exchange even when one tool result fills the entire budget.
        if (recent < keep || (role !== "user" && role !== "assistant")) continue;
        const first = entries[0]?.sourceEntry;
        const previous = first?.type === "compaction" ? first : undefined;
        const history = entries
            .slice(0, i)
            .flatMap((entry) =>
                entry.sourceEntry.type === "compaction"
                    ? []
                    : entry.messages.filter((m) => m.role !== "system"),
            );
        if (!history.length) return;
        return {
            messagesToSummarize: history,
            firstKeptEntryId: sourceEntry.id,
            previousSummary: previous?.summary,
            fileOps: files(history, previous?.details),
        };
    }
}

interface Job {
    controller: AbortController;
    sessionId: string;
    startedAt: number;
    key: string;
    anchor: string;
    checkpoint?: string;
    draft?: CompactionEntryDraft;
    finished: boolean;
}

export default function asyncCompaction(pi: ExtensionAPI) {
    let job: Job | undefined;
    let turnTokens = 0;
    let unsubscribe: (() => void) | undefined;
    const activity = createActivityProvider(pi.events, "compaction", () =>
        job && !job.finished
            ? [{ id: job.anchor, label: "Preparing summary", startedAt: job.startedAt }]
            : [],
    );
    function disarm() {
        unsubscribe?.();
        unsubscribe = undefined;
        turnTokens = 0;
    }
    function reset() {
        disarm();
        if (!job) return;
        const old = job;
        job = undefined;
        old.controller.abort();
        activity.set(old.sessionId, false);
    }
    pi.on("session_start", (_, ctx) => {
        reset();
        activity.start(ctx.sessionManager.getSessionId());
    });
    pi.on("session_shutdown", () => {
        reset();
        activity.dispose();
    });
    pi.on("session_tree", reset);
    pi.on("model_select", reset);
    pi.on("session_before_compact", reset);
    pi.on("session_compact", reset);

    function budget(model: NonNullable<ExtensionContext["model"]>) {
        const options = pi.getSettings().compaction;
        const override = options?.modelOverrides?.[`${model.provider}/${model.id}`];
        const reserve =
            override?.reserveTokens ??
            options?.reserveTokens ??
            DEFAULT_COMPACTION_SETTINGS.reserveTokens;
        if (
            options?.enabled === false ||
            model.contextWindow - reserve <= model.contextWindow * ADOPT
        )
            return;
        const keep =
            override?.keepRecentTokens ??
            options?.keepRecentTokens ??
            DEFAULT_COMPACTION_SETTINGS.keepRecentTokens;
        return { reserve, keep };
    }

    // Assistant usage excludes the results that Pi will append before its next threshold check.
    // Only request a full boundary preview on a possible preparation or adoption turn.
    pi.on("message_end", ({ message }, ctx) => {
        if (message.role === "assistant") {
            if (message.stopReason !== "stop" && message.stopReason !== "toolUse") return reset();
            disarm();
            turnTokens = calculateContextTokens(message.usage);
        } else if (message.role === "toolResult" && turnTokens && !unsubscribe) {
            turnTokens += estimateTokens(message);
        } else return;

        const { model } = ctx;
        if (!model?.contextWindow || turnTokens < model.contextWindow * PREPARE) return;
        const adopting = turnTokens >= model.contextWindow * ADOPT;
        if (adopting ? !job?.draft : job) return;
        if (!budget(model)) return reset();
        unsubscribe = pi.on("turn_end", boundary);
    });

    function boundary(event: TurnEndEvent, ctx: ExtensionContext) {
        disarm();
        const { message, context } = event;
        const { model } = ctx;
        if (
            !model ||
            message.role !== "assistant" ||
            event.outcome !== "completed" ||
            message.model !== model.id ||
            message.provider !== model.provider ||
            event.entries.some((e) => e.type === "compaction" || e.type === "context_edit")
        )
            return reset();
        // Recheck the finalized batch: subsequent tools or extensions can change its size.
        const usage = calculateContextTokens(message.usage);
        const tokens = event.toolResults.reduce(
            (sum, result) => sum + estimateTokens(result),
            usage,
        );
        const window = model.contextWindow;
        if (!window || !usage || usage >= window || tokens < window * PREPARE) return reset();
        const settings = budget(model);
        if (!settings) return reset();
        const { reserve, keep } = settings;

        const sessionId = ctx.sessionManager.getSessionId();
        const key = JSON.stringify([
            model.provider,
            model.id,
            window,
            reserve,
            keep,
            pi.getThinkingLevel(),
        ]);
        const first = context.contextEntries[0]?.sourceEntry;
        const checkpoint = first?.type === "compaction" ? first.id : undefined;
        if (job) {
            // An immutable ancestor pins the whole prefix. Only append-only progress is reusable.
            const { anchor } = job;
            const index = context.contextEntries.findIndex((e) => e.sourceEntry.id === anchor);
            if (
                job.sessionId !== sessionId ||
                job.key !== key ||
                job.checkpoint !== checkpoint ||
                index < 0 ||
                context.contextEntries
                    .slice(index + 1)
                    .some(
                        (e) =>
                            e.sourceEntry.type === "context_edit" ||
                            e.sourceEntry.type === "compaction",
                    )
            )
                return reset();
            if (tokens >= window * ADOPT && job.draft) {
                const draft = job.draft;
                reset();
                return { entries: [...event.entries, draft] };
            }
            return;
        }
        if (tokens >= window * ADOPT) return;
        const plan = prefix(event, keep);
        if (!plan) return;
        const current: Job = {
            sessionId,
            key,
            checkpoint,
            controller: new AbortController(),
            startedAt: Date.now(),
            anchor: event.messageEntryId,
            finished: false,
        };
        job = current;
        activity.set(sessionId, true);
        // One request per context cycle, even on failure. Never await it on the agent's path.
        const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(180_000)]);
        void compact(
            {
                ...plan,
                tokensBefore: tokens,
                turnPrefixMessages: [],
                isSplitTurn: false,
                settings: { enabled: true, keepRecentTokens: keep, reserveTokens: reserve },
            },
            model,
            undefined,
            undefined,
            "Preserve any unfinished turn.",
            signal,
            pi.getThinkingLevel(),
            async (m, context, options) => {
                const stream = ctx.modelRegistry.streamSimple(m, context, options);
                const { stopReason, usage, content } = await stream.result();
                signal.throwIfAborted();
                if (ctx.sessionManager.getSessionId() !== sessionId)
                    throw new Error("Session changed");
                // Record even a truncated or unused result, once. No second charge on the draft.
                pi.appendUsage({
                    kind: "async_compaction",
                    provider: model.provider,
                    model: model.id,
                    usage,
                });
                // Reject an empty reply before Pi appends the deterministic file lists.
                if (
                    stopReason !== "stop" ||
                    !content.some((c) => c.type === "text" && c.text.trim())
                )
                    throw new Error("Incomplete summary");
                return stream;
            },
        )
            .then(({ summary, details, firstKeptEntryId }) => {
                if (job === current && summary.trim())
                    current.draft = { type: "compaction", summary, firstKeptEntryId, details };
            })
            .catch(() => {
                /* Leave native compaction untouched. */
            })
            .finally(() => {
                current.finished = true;
                if (job === current) activity.set(sessionId, false);
            });
    }
}
