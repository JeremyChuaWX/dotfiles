import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const SUBAGENT_JOBS_CHANNEL = "pi.subagents.jobs";
export type SubagentJobsEvent = { sessionId: string; jobs: Job[] };

type Task = { profile: string; task: string; cwd: string };
export type JobConfig = Task & {
    tools: readonly string[];
    model: string;
    thinkingLevel: ThinkingLevel;
    systemPrompt: string;
    promptMode: "replace" | "append";
    inactivityMs: number;
    hardMs: number;
};

export type JobUsage = { input: number; output: number; totalTokens: number; cost: number };
export type RunResult = { text: string; usage: JobUsage; partial: boolean; error?: string };
type Status = "completed" | "failed" | "cancelled" | "timed_out";
export type Job = Task & {
    id: string;
    state: "queued" | "running" | Status;
    createdAt: number;
    startedAt?: number;
    endedAt?: number;
    usage?: JobUsage;
    result?: RunResult;
    error?: string;
};
export type JobResult = Omit<RunResult, "usage"> & { job: Job; status: Status; runtimeMs: number; usage?: JobUsage };
export type Runner = (config: JobConfig, signal: AbortSignal, onActivity: (usage?: JobUsage) => void) => Promise<RunResult>;
export type Deliver = (result: JobResult) => void;
