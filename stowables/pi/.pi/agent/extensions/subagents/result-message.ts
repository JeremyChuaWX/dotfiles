import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getMarkdownTheme, type MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text } from "@earendil-works/pi-tui";
import { formatTokens } from "../lib/tokens.ts";
import { clip, seconds } from "./manager.ts";
import type { JobResult } from "./protocol.ts";

const limit = 16_384;

function preview(text: string) {
    if (text.length <= limit) return text;
    const excerpt = clip(text, limit);
    try {
        const path = join(mkdtempSync(join(tmpdir(), "pi-subagent-")), "result.md");
        writeFileSync(path, text, { mode: 0o600, flag: "wx" });
        return `Output truncated. Full output: ${path}\n\n${excerpt}`;
    } catch {
        return `Output truncated; full output could not be saved.\n\n${excerpt}`;
    }
}

export function resultText({ id, label, status, runtimeMs, totalTokens, error, text }: JobResult) {
    const tokens = totalTokens === undefined ? "" : `, ${formatTokens(totalTokens)} tokens`;
    const partial = error && text ? ", partial output" : "";
    const header = `[${id}] ${status} in ${seconds(runtimeMs)}${tokens}${partial}: ${label}`;
    return [header, error && `Error: ${clip(error, 1024)}`, preview(text)]
        .filter(Boolean)
        .join("\n\n");
}

// Both current and persisted completions have a summary on the first line.
export const renderResultMessage: MessageRenderer = (
    { content },
    { expanded, outputPad, keyHint },
    theme,
) => {
    if (typeof content !== "string") return undefined;
    const [header] = content.split("\n", 1);
    const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));
    const hint = expanded ? "" : ` (${keyHint("app.tools.expand", "to expand")})`;
    box.addChild(new Text(theme.fg("toolTitle", header) + hint, 0, 0));
    if (expanded)
        box.addChild(new Markdown(content.slice(header.length), 0, 0, getMarkdownTheme()));
    return box;
};
