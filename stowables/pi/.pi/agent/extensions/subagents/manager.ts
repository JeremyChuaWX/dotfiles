import type { Deliver, Job, JobConfig, JobUsage, Runner } from "./protocol.ts";

type Options = {
    run: Runner; deliver: Deliver; onChange?: (jobs: Job[]) => void;
    maxActive: number; maxQueued: number;
};
type Entry = {
    job: Job; config: JobConfig; controller: AbortController;
    running?: Promise<void>; onComplete?: Deliver;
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
        this.entries.set(job.id, { job, config, controller: new AbortController(), onComplete });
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
            if (job.state !== "queued" && job.state !== "running") continue;
            if (job.state === "queued") this.entries.delete(job.id);
            job.state = "cancelled";
            entry.controller.abort();
            this.finish(entry);
        }
        this.notify();
        return Promise.resolve(entries.map(({ job }) => ({ ...job })));
    }

    async shutdown() {
        this.closed = true;
        if (!this.entries.size) return;
        void this.cancel([...this.entries.keys()]);
        const done = Promise.allSettled(Array.from(this.entries.values(), e => e.running));
        const grace = Promise.withResolvers<void>();
        const timer = setTimeout(grace.resolve, 5000);
        timer.unref?.();
        await Promise.race([done, grace.promise]);
        clearTimeout(timer);
        this.entries.clear();
    }

    private pump() {
        // A cancelled or timed-out runner still owns its slot until it actually exits.
        const queue = [...this.entries.values()].filter(e => e.job.state === "queued");
        const slots = this.options.maxActive - (this.entries.size - queue.length);
        if (!this.closed) {
            for (const entry of queue.slice(0, slots)) entry.running = this.launch(entry);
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
            this.finish(entry);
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
            const result = await this.options.run(config, controller.signal, activity);
            if (!controller.signal.aborted) {
                job.result = result;
                job.error = result.error;
            }
        } catch (error) {
            if (!controller.signal.aborted) job.error = String(error instanceof Error ? error.message : error) || "Child failed.";
        } finally {
            controller.signal.removeEventListener("abort", clearTimers);
            clearTimers();
        }
        // Cancellation settles callers immediately, but only a real exit frees capacity.
        if (!this.entries.delete(job.id)) return;
        try { if (!controller.signal.aborted) this.finish(entry); }
        finally { this.pump(); }
    }

    private finish({ job, onComplete }: Entry) {
        const status = job.state === "cancelled" || job.state === "timed_out" ? job.state : job.error ? "failed" : "completed";
        job.state = status;
        job.endedAt = Date.now();
        const deliver = onComplete ?? (!this.closed && status !== "cancelled" ? this.options.deliver : undefined);
        deliver?.({ job: { ...job }, status, runtimeMs: job.endedAt - (job.startedAt ?? job.createdAt),
            text: job.result?.text ?? "", partial: job.result?.partial ?? false, usage: job.result?.usage, error: job.error });
    }
}
