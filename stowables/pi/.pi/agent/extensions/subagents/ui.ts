import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatTokens } from "../lib/tokens.ts";
import { seconds } from "./manager.ts";
import { SUBAGENT_JOBS_CHANNEL, type Job, type SubagentJobsEvent } from "./protocol.ts";

export function registerSubagentUI(pi: ExtensionAPI, ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    const sessionId = ctx.sessionManager.getSessionId();
    ctx.ui.setWidget("subagents", (tui, theme) => {
        let jobs: Job[] = [];
        const unsubscribe = pi.events.on(SUBAGENT_JOBS_CHANNEL, value => {
            const event = value as SubagentJobsEvent;
            if (event?.sessionId !== sessionId || !Array.isArray(event.jobs)) return;
            jobs = event.jobs;
            tui.requestRender();
        });
        const timer = setInterval(() => { if (jobs.length) tui.requestRender(); }, 1000).unref();
        return {
            dispose() { unsubscribe(); clearInterval(timer); },
            invalidate() {},
            render(width) {
                const now = Date.now();
                return jobs.map(job => {
                    const elapsed = seconds(now - (job.startedAt ?? job.createdAt));
                    const line = `[${job.id}] ${job.state} ${elapsed} ${formatTokens(job.usage?.totalTokens ?? 0)}`;
                    return truncateToWidth(theme.fg("dim", line), width);
                });
            },
        };
    }, { placement: "aboveEditor" });
}
