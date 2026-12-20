import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    createAgentSession,
    DefaultResourceLoader,
    getAgentDir,
    SessionManager,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { JobUsage, Runner, RunResult } from "./protocol.ts";

// Only the terminal reply answers the task. getLastAssistantText() can skip errors
// and return a previous progress message, which is not a successful result.
export function finalReply(last: AssistantMessage | undefined, usage: JobUsage): RunResult {
    const text =
        last?.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("")
            .trim() ?? "";
    if (last?.stopReason === "stop" && text) return { text, usage, partial: false };
    const error =
        last?.errorMessage ||
        (last?.stopReason === "length"
            ? "Output token limit reached."
            : !last || last.stopReason === "stop"
              ? "No final assistant text."
              : `Child stopped: ${last.stopReason}.`);
    return { text, usage, partial: !!text, error };
}

export function createRunner(
    ctx: ExtensionContext,
    record: (message: AssistantMessage) => void,
): Runner {
    return async (config, signal, activity) => {
        const { cwd, systemPrompt, task, tools, thinkingLevel } = config;
        const slash = config.model.indexOf("/");
        const model = ctx.modelRegistry.find(
            config.model.slice(0, slash),
            config.model.slice(slash + 1),
        );
        if (!model) throw new Error(`Unknown model: ${config.model}`);
        signal.throwIfAborted();
        const loader = new DefaultResourceLoader({
            cwd,
            agentDir: getAgentDir(),
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
            ...(config.promptMode === "replace"
                ? { systemPrompt }
                : { appendSystemPrompt: [systemPrompt] }),
        });
        await loader.reload();
        signal.throwIfAborted();
        const { session } = await createAgentSession({
            cwd,
            model,
            thinkingLevel,
            tools: [...tools],
            resourceLoader: loader,
            sessionManager: SessionManager.inMemory(cwd),
        });
        const abort = () => void session.abort().catch(() => {});
        const totals = { input: 0, output: 0, totalTokens: 0, cost: 0 };
        let last: AssistantMessage | undefined;
        try {
            signal.throwIfAborted();
            signal.addEventListener("abort", abort, { once: true });
            session.subscribe((event) => {
                if (event.type === "message_end" && event.message.role === "assistant") {
                    last = event.message;
                    const { usage } = last;
                    totals.input += usage.input;
                    totals.output += usage.output;
                    totals.totalTokens += usage.totalTokens;
                    totals.cost += usage.cost.total;
                    activity({ ...totals });
                    record(last);
                } else if (
                    [
                        "message_update",
                        "message_end",
                        "tool_execution_start",
                        "tool_execution_update",
                        "tool_execution_end",
                        "auto_retry_start",
                        "compaction_start",
                    ].includes(event.type)
                )
                    activity();
            });
            await session.prompt(task, { expandPromptTemplates: false, source: "extension" });
            return finalReply(last, totals);
        } finally {
            signal.removeEventListener("abort", abort);
            session.dispose();
        }
    };
}
