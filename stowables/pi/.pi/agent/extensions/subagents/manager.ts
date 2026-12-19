import type { Deliver, Job, JobConfig, JobUsage, Runner } from "./protocol.ts";

type Options = {
    run: Runner; deliver: Deliver; onChange?: (jobs: Job[]) => void;
    maxActive: number; maxQueued: number;
};
type Entry = {
    job: Job; config: JobConfig; controller: AbortController;
    done: PromiseWithResolvers<Job>; onComplete?: Deliver;
};
export const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;

export class Manager {
    private readonly options: Options;
    private readonly entries = new Map<string, Entry>();
    private readonly counters = new Map<string, number>();
    private closed = false;

    constructor(options: Options) { this.options = options; }

    list() {
        return Array.from(this.entries.values(), ({ job }) => ({ ...job }))
            .filter(job => job.state === "queued" || job.state === "running");
    }

    private notify() {
        try { this.options.onChange?.(this.list()); } catch { /* A widget cannot interrupt execution. */ }
    }

    spawn(config: JobConfig, onComplete?: Deliver): Job {
        if (this.closed) throw new Error("Subagents are shutting down.");
        const { maxActive, maxQueued } = this.options;
        if (this.entries.size >= maxActive + maxQueued) throw new Error(`Subagent queue is full (${maxQueued} queued, ${maxActive} running).`);
        const { profile, task, cwd } = config;
        const n = (this.counters.get(profile) ?? 0) + 1;
        this.counters.set(profile, n);
        const job: Job = { id: `${profile}_${n}`, profile, task, cwd, state: "queued", createdAt: Date.now() };
        this.entries.set(job.id, { job, config, controller: new AbortController(), done: Promise.withResolvers<Job>(), onComplete });
        this.pump();
        return { ...job };
    }

    cancel(ids: string[]): Promise<Job[]> {
        const entries = ids.map(id => {
            const entry = this.entries.get(id);
            if (!entry) throw new Error(`Unknown subagent job: ${id}`);
            return entry;
        });
        for (const entry of entries) {
            const { job } = entry;
            if (job.state === "queued") {
                job.state = "cancelled";
                this.finish(entry);
            } else if (job.state === "running") {
                job.state = "cancelled";
                entry.controller.abort();
            }
        }
        this.notify();
        return Promise.all(entries.map(e => e.done.promise));
    }

    async shutdown() {
        this.closed = true;
        if (!this.entries.size) return;
        const done = this.cancel([...this.entries.keys()]);
        const grace = Promise.withResolvers<void>();
        const timer = setTimeout(grace.resolve, 5000);
        timer.unref?.();
        await Promise.race([done, grace.promise]);
        clearTimeout(timer);
        // Release blocking callers even when a child ignored abort past the grace period.
        for (const entry of this.entries.values()) this.finish(entry);
    }

    private pump() {
        // A cancelled or timed-out runner still owns its slot until it actually exits.
        const queue = [...this.entries.values()].filter(e => e.job.state === "queued");
        const slots = this.options.maxActive - (this.entries.size - queue.length);
        if (!this.closed) {
            for (const entry of queue.slice(0, slots)) void this.launch(entry);
        }
        this.notify();
    }

    private async launch(entry: Entry) {
        const { job, controller, config } = entry;
        job.state = "running";
        job.startedAt = Date.now();
        const timeout = (reason: string) => {
            if (job.state !== "running") return;
            job.state = "timed_out";
            job.error = `Timed out: ${reason}.`;
            controller.abort();
            this.notify();
        };
        const hard = setTimeout(() => timeout(`hard limit of ${seconds(config.hardMs)} reached`), config.hardMs);
        hard.unref?.();
        let idle: NodeJS.Timeout | undefined;
        const activity = (usage?: JobUsage) => {
            if (job.state !== "running") return;
            clearTimeout(idle);
            idle = setTimeout(() => timeout(`no activity for ${seconds(config.inactivityMs)}`), config.inactivityMs);
            idle.unref?.();
            if (usage) { job.usage = usage; this.notify(); }
        };
        activity();
        const clearTimers = () => { clearTimeout(hard); clearTimeout(idle); };
        controller.signal.addEventListener("abort", clearTimers, { once: true });
        try {
            job.result = await this.options.run(config, controller.signal, activity);
            if (!controller.signal.aborted) job.error = job.result.error;
        } catch (error) {
            if (!controller.signal.aborted) job.error = String(error instanceof Error ? error.message : error) || "Child failed.";
        } finally {
            controller.signal.removeEventListener("abort", clearTimers);
            clearTimers();
        }
        try { this.finish(entry); }
        finally { this.pump(); }
    }

    private finish({ job, done, onComplete }: Entry) {
        if (!this.entries.delete(job.id)) return; // Already released by shutdown.
        const status = job.state === "cancelled" || job.state === "timed_out" ? job.state : job.error ? "failed" : "completed";
        job.state = status;
        job.endedAt = Date.now();
        done.resolve({ ...job });
        const deliver = onComplete ?? (!this.closed && status !== "cancelled" ? this.options.deliver : undefined);
        deliver?.({ job: { ...job }, status, runtimeMs: job.endedAt - (job.startedAt ?? job.createdAt),
            text: job.result?.text ?? "", partial: job.result?.partial ?? false, usage: job.result?.usage, error: job.error });
    }
}
