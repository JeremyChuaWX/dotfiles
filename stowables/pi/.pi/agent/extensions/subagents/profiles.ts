import { readFileSync } from "node:fs";

const prompt = (name: string) => readFileSync(new URL(`./profiles/${name}/prompt.md`, import.meta.url), "utf8");
const limits = { inactivityMs: 10 * 60_000, hardMs: 60 * 60_000 };

export const profiles = [
    {
        name: "explorer", label: "Explorer", blocking: true,
        description: "Run a read-only subagent for focused codebase exploration. Wait for its findings. It can read, grep, find and list files but cannot run commands or modify files.",
        promptSnippet: "Delegate read-only codebase exploration and wait for its findings",
        promptGuidelines: [
            "Use explorer for read-only codebase exploration, locating relevant code, and explaining existing behavior.",
            "Give explorer a focused, self-contained prompt; child context files, skills, and extensions are disabled.",
            "Explorer returns its findings directly; no separate wait or polling tool is needed.",
        ],
        config: { ...limits, tools: ["read", "grep", "find", "ls"], model: "openai/gpt-6-luna", thinkingLevel: "high",
            systemPrompt: prompt("explorer"), promptMode: "replace" } as const,
    },
    {
        name: "worker", label: "Worker", blocking: false,
        description: "Start a write-capable background subagent and return its job ID immediately. The result is injected on completion. It can edit files and run arbitrary shell commands and is not sandboxed.",
        promptSnippet: "Delegate write-capable coding work to a background subagent",
        promptGuidelines: [
            "Use worker when the user asks to delegate implementation, debugging, testing, review, or other write-capable coding work.",
            "Give worker a focused, self-contained prompt; child context files, skills, and extensions are disabled.",
            "Issue multiple independent worker calls in the same turn when their tasks can run in parallel.",
            "After worker starts, do not wait or poll subagent_list. Continue only independent useful work; otherwise end your turn while it runs in the background.",
        ],
        config: { ...limits, tools: ["read", "bash", "edit", "write", "grep", "find", "ls"], model: "openai/gpt-6.1-sol", thinkingLevel: "medium",
            systemPrompt: prompt("worker"), promptMode: "append" } as const,
    },
];
