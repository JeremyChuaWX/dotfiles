import { homedir } from "node:os";
import { sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatTokens } from "../lib/tokens.ts";

export default function statusline(pi: ExtensionAPI) {
    pi.on("session_start", (_event, ctx) => {
        if (ctx.mode !== "tui") return;
        const home = homedir();
        let usage: { leaf: string | null; model: typeof ctx.model; text: string } | undefined;
        ctx.ui.setFooter((tui, theme, data) => ({
            dispose: data.onBranchChange(() => tui.requestRender()),
            invalidate() {},
            render(width) {
                const cwd = ctx.sessionManager.getCwd();
                const dir =
                    cwd === home || cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
                // Pi projects the whole branch for getContextUsage(), even on cursor redraws.
                const leaf = ctx.sessionManager.getLeafId();
                const model = ctx.model;
                if (!usage || usage.leaf !== leaf || usage.model !== model) {
                    const tokens = ctx.getContextUsage()?.tokens;
                    usage = {
                        leaf,
                        model,
                        text: tokens == null ? "—" : tokens === 0 ? "0.0k" : formatTokens(tokens),
                    };
                }
                const name = model?.id || "no-model";
                const thinking = model?.reasoning ? pi.getThinkingLevel() : "";
                const parts = [
                    dir,
                    data.getGitBranch(),
                    usage.text,
                    thinking ? `${name} ${thinking}` : name,
                ];
                return [
                    truncateToWidth(
                        theme.fg("dim", parts.filter(Boolean).join(" | ")),
                        width,
                        theme.fg("dim", "..."),
                    ),
                ];
            },
        }));
    });
}
