import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export type JobConfig = {
    profile: string;
    task: string;
    cwd: string;
    tools: readonly string[];
    model: string;
    thinkingLevel: ThinkingLevel;
    systemPrompt: string;
    promptMode: "replace" | "append";
    inactivityMs: number;
    hardMs: number;
};

export type Status = "completed" | "failed" | "cancelled" | "timed_out";
export type Job = {
    id: string;
    label: string;
    state: "queued" | "running" | Status;
    createdAt: number;
    startedAt?: number;
    totalTokens?: number;
};
export type RunResult = { text: string; error?: string };
export type JobResult = RunResult &
    Pick<Job, "id" | "label" | "totalTokens"> & {
        status: Status;
        runtimeMs: number;
    };
export type Runner = (
    config: JobConfig,
    signal: AbortSignal,
    onActivity: (totalTokens?: number) => void,
) => Promise<RunResult>;
export type Deliver = (result: JobResult) => void;
