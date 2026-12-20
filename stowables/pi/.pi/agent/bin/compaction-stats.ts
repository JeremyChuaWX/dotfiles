import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Opt in with -e. Keep counters in this extension instance, never in the transcript.
export default function compactionStats(pi: ExtensionAPI) {
    let started: number | undefined;
    let replies = 0;
    let summaryTokens = 0;
    let lastInput = "none";
    let before = "none";
    let after = "none";
    const totals = new Map<string, { count: number; ms: number }>();

    pi.on("session_start", () => {
        totals.clear();
        started = undefined;
        replies = summaryTokens = 0;
        lastInput = before = after = "none";
    });
    pi.on("session_before_compact", () => {
        started = performance.now();
    });
    function finish(label: string) {
        const total = totals.get(label) ?? { count: 0, ms: 0 };
        total.count++;
        if (started !== undefined) total.ms += performance.now() - started;
        started = undefined;
        totals.set(label, total);
    }
    pi.on("session_compact_failed", ({ reason, aborted }) => {
        finish(`${reason} ${aborted ? "aborted" : "failed"}`);
    });
    pi.on("session_compact", ({ reason, compactionEntry }) => {
        finish(reason);
        summaryTokens += compactionEntry.usage?.totalTokens ?? 0;
        before = lastInput;
        after = "pending";
    });
    pi.on("message_end", ({ message }) => {
        if (message.role !== "assistant") return;
        replies++;
        if (message.stopReason === "error" || message.stopReason === "aborted") return;
        const { input, cacheRead, cacheWrite } = message.usage;
        lastInput = `${cacheRead} cached / ${input + cacheRead + cacheWrite} input`;
        if (after === "pending") after = lastInput;
    });
    pi.registerCommand("compact-stats", {
        description: "Show in-memory compaction counters since session start or reload",
        handler: async (_, ctx) => {
            const lines = [
                `${replies} assistant messages, ${summaryTokens} reported summary tokens`,
            ];
            for (const [label, { count, ms }] of totals) {
                lines.push(`${label}: ${count}, ${Math.round(ms)} ms total`);
            }
            lines.push(`Around last compaction: ${before} → ${after}`);
            ctx.ui.notify(lines.join("\n"), "info");
        },
    });
}
