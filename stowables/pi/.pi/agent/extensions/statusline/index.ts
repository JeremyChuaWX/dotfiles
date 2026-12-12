import { homedir } from "node:os";
import { sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatTokens } from "../lib/tokens.ts";

export default function statusline(pi: ExtensionAPI) {
    pi.on("session_start", (_event, ctx) => {
        const home = homedir();
        ctx.ui.setFooter((tui, theme, data) => ({
            dispose: data.onBranchChange(() => tui.requestRender()),
            invalidate() {},
            render(width) {
                const cwd = ctx.sessionManager.getCwd();
                const dir = cwd === home || cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
                const tokens = ctx.getContextUsage()?.tokens;
                const model = ctx.model?.id || "no-model";
                const thinking = ctx.model?.reasoning ? pi.getThinkingLevel() : "";
                const parts = [dir, data.getGitBranch(), tokens ? formatTokens(tokens) : "0.0k", thinking ? `${model} ${thinking}` : model];
                return [truncateToWidth(theme.fg("dim", parts.filter(Boolean).join(" | ")), width, theme.fg("dim", "..."))];
            },
        }));
    });
}
