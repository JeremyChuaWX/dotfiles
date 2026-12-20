import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    type AgentSessionEvent,
    createAgentSession,
    DefaultResourceLoader,
    getAgentDir,
    SessionManager,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { Runner, RunResult } from "./protocol.ts";

// Only the terminal reply answers the task. getLastAssistantText() can skip errors
// and return a previous progress message, which is not a successful result.
export function finalReply(last: AssistantMessage | undefined): RunResult {
    const text =
        last?.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("")
            .trim() ?? "";
    if (last?.stopReason === "stop" && text) return { text };
    const error =
        last?.errorMessage ||
        (last?.stopReason === "length"
            ? "Output token limit reached."
            : !last || last.stopReason === "stop"
              ? "No final assistant text."
              : `Child stopped: ${last.stopReason}.`);
    return { text, error };
}

type Charge = Pick<AssistantMessage, "provider" | "model" | "usage">;

// Pi aggregates both calls of a split summary into one successful result.
export function childUsage(
    event: AgentSessionEvent,
    model: { provider: string; id: string },
): Charge | undefined {
    if (event.type === "message_end" && event.message.role === "assistant") return event.message;
    if (event.type === "compaction_end" && !event.aborted && event.result?.usage)
        return { provider: model.provider, model: model.id, usage: event.result.usage };
}

export function createRunner(ctx: ExtensionContext, record: (message: Charge) => void): Runner {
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
        let totalTokens = 0;
        let last: AssistantMessage | undefined;
        try {
            signal.throwIfAborted();
            signal.addEventListener("abort", abort, { once: true });
            session.subscribe((event) => {
                if (event.type === "message_end" && event.message.role === "assistant")
                    last = event.message;
                const charge = childUsage(event, model);
                if (charge) {
                    totalTokens += charge.usage.totalTokens;
                    activity(totalTokens);
                    record(charge);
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
            return finalReply(last);
        } finally {
            signal.removeEventListener("abort", abort);
            session.dispose();
        }
    };
}
