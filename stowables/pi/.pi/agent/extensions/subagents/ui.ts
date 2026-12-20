import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatTokens } from "../lib/tokens.ts";
import { seconds } from "./manager.ts";
import type { Job } from "./protocol.ts";

export function createJobWidget(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    let jobs: Job[] = [];
    let redraw: (() => void) | undefined;
    return (next: Job[]) => {
        jobs = next;
        if (!jobs.length) {
            if (redraw) ctx.ui.setWidget("subagents", undefined);
            return;
        }
        if (redraw) return redraw();
        ctx.ui.setWidget(
            "subagents",
            (tui, theme) => {
                redraw = () => tui.requestRender();
                const timer = setInterval(redraw, 1000).unref();
                return {
                    dispose() {
                        clearInterval(timer);
                        redraw = undefined;
                    },
                    invalidate() {},
                    render(width) {
                        const now = Date.now();
                        return jobs.map((job) => {
                            const elapsed = seconds(now - (job.startedAt ?? job.createdAt));
                            const line = `[${job.id}] ${job.state} ${elapsed} ${formatTokens(job.usage?.totalTokens ?? 0)}`;
                            return truncateToWidth(theme.fg("dim", line), width);
                        });
                    },
                };
            },
            { placement: "aboveEditor" },
        );
    };
}
