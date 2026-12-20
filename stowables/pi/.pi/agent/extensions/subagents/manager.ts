import type { Deliver, Job, JobConfig, Runner, RunResult, Status } from "./protocol.ts";

type Options = {
    run: Runner;
    deliver: Deliver;
    onChange?: (jobs: Job[]) => void;
    maxActive: number;
    maxQueued: number;
};
type Entry = {
    job: Job;
    config: JobConfig;
    controller: AbortController;
    admission?: NodeJS.Timeout;
    running?: Promise<void>;
    onComplete?: Deliver;
};
export const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;
export const clip = (text: string, limit: number) =>
    text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";

export class Manager {
    private readonly options: Options;
    private readonly entries = new Map<string, Entry>();
    private readonly counters = new Map<string, number>();
    private closed = false;

    constructor(options: Options) {
        this.options = options;
    }

    list() {
        return Array.from(this.entries.values(), ({ job }) => ({ ...job })).filter(
            (job) => job.state === "queued" || job.state === "running",
        );
    }

    private notify() {
        try {
            this.options.onChange?.(this.list());
        } catch {
            /* A widget cannot interrupt execution. */
        }
    }

    spawn(config: JobConfig, onComplete?: Deliver): Job {
        if (this.closed) throw new Error("Subagents are shutting down.");
        const { maxActive, maxQueued } = this.options;
        if (this.entries.size >= maxActive + maxQueued)
            throw new Error(`Subagent queue is full (${maxQueued} queued, ${maxActive} running).`);
        const { profile, task } = config;
        const n = (this.counters.get(profile) ?? 0) + 1;
        this.counters.set(profile, n);
        const job: Job = {
            id: `${profile}_${n}`,
            label: clip(task.trim().replace(/\s+/g, " "), 80),
            state: "queued",
            createdAt: Date.now(),
        };
        const entry: Entry = { job, config, controller: new AbortController(), onComplete };
        this.entries.set(job.id, entry);
        this.pump();
        // A child that ignores abort can own a slot forever. Queue time is separate from runtime.
        if (job.state === "queued") {
            entry.admission = setTimeout(() => this.expire(entry), config.inactivityMs);
            entry.admission.unref?.();
        }
        return { ...job };
    }

    cancel(ids: string[]): Promise<Job[]> {
        const entries = ids.map((id) => {
            const entry = this.entries.get(id);
            if (!entry) throw new Error(`Unknown subagent job: ${id}`);
            return entry;
        });
        for (const entry of entries) this.stop(entry);
        this.notify();
        return Promise.resolve(entries.map(({ job }) => ({ ...job })));
    }

    private expire(entry: Entry) {
        if (entry.job.state === "queued")
            this.stop(entry, `${seconds(entry.config.inactivityMs)} in queue without a slot`);
    }

    private stop(entry: Entry, timeout?: string) {
        const { job } = entry;
        if (job.state !== "queued" && job.state !== "running") return;
        if (job.state === "queued") {
            clearTimeout(entry.admission);
            this.entries.delete(job.id);
        }
        this.finish(entry, timeout ? "timed_out" : "cancelled", {
            text: "",
            error: timeout ? `Timed out: ${timeout}.` : undefined,
        });
        if (timeout) this.notify(); // Explicit cancellation publishes once for the whole batch.
    }

    async shutdown() {
        this.closed = true;
        if (!this.entries.size) return;
        void this.cancel([...this.entries.keys()]);
        const done = Promise.allSettled(Array.from(this.entries.values(), (e) => e.running));
        const grace = Promise.withResolvers<void>();
        const timer = setTimeout(grace.resolve, 5000);
        timer.unref?.();
        await Promise.race([done, grace.promise]);
        clearTimeout(timer);
        this.entries.clear();
    }

    private pump() {
        // A cancelled or timed-out runner still owns its slot until it actually exits.
        const queue = [...this.entries.values()].filter((e) => e.job.state === "queued");
        let slots = this.options.maxActive - (this.entries.size - queue.length);
        for (const entry of queue) {
            if (this.closed || slots <= 0) break;
            // On wake a runner can finish before overdue timers have fired.
            if (Date.now() - entry.job.createdAt >= entry.config.inactivityMs) {
                this.expire(entry);
                continue;
            }
            slots--;
            entry.running = this.launch(entry);
        }
        this.notify();
    }

    private async launch(entry: Entry) {
        const { job, controller, config } = entry;
        clearTimeout(entry.admission);
        job.state = "running";
        job.startedAt = Date.now();
        const hard = setTimeout(
            () => this.stop(entry, `hard limit of ${seconds(config.hardMs)} reached`),
            config.hardMs,
        );
        hard.unref?.();
        let idle: NodeJS.Timeout | undefined;
        const activity = (totalTokens?: number) => {
            if (job.state !== "running") return;
            clearTimeout(idle);
            idle = setTimeout(
                () => this.stop(entry, `no activity for ${seconds(config.inactivityMs)}`),
                config.inactivityMs,
            );
            idle.unref?.();
            if (totalTokens !== undefined) {
                job.totalTokens = totalTokens;
                this.notify();
            }
        };
        activity();
        const clearTimers = () => {
            clearTimeout(hard);
            clearTimeout(idle);
        };
        controller.signal.addEventListener("abort", clearTimers, { once: true });
        let result: RunResult;
        try {
            result = await this.options.run(config, controller.signal, activity);
        } catch (error) {
            result = {
                text: "",
                error: String(error instanceof Error ? error.message : error) || "Child failed.",
            };
        } finally {
            controller.signal.removeEventListener("abort", clearTimers);
            clearTimers();
        }
        // Cancellation settles callers immediately, but only a real exit frees capacity.
        if (!this.entries.delete(job.id)) return;
        if (!controller.signal.aborted)
            this.finish(entry, result.error ? "failed" : "completed", result);
        this.pump();
    }

    private finish({ job, controller, onComplete }: Entry, status: Status, result: RunResult) {
        job.state = status;
        if (status === "cancelled" || status === "timed_out") controller.abort();
        const deliver =
            onComplete ??
            (!this.closed && status !== "cancelled" ? this.options.deliver : undefined);
        try {
            deliver?.({
                ...result,
                id: job.id,
                label: job.label,
                totalTokens: job.totalTokens,
                status,
                runtimeMs: Date.now() - (job.startedAt ?? job.createdAt),
            });
        } catch (error) {
            console.error(`Could not deliver ${job.id}:`, error);
        }
    }
}
