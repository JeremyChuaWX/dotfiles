import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getMarkdownTheme, type MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { seconds } from "./manager.ts";
import type { JobResult } from "./protocol.ts";

function save(dir: string, id: string, text: string) {
    const path = join(dir, `${id}.md`);
    try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(path, text, { mode: 0o600, flag: "wx" });
        return path;
    } catch (error) {
        return `not written (${error instanceof Error ? error.message : error})`;
    }
}

function summary({ status, runtimeMs, partial, totalTokens }: Details): string {
    const tokens = totalTokens === undefined ? "" : `, ${Math.round(totalTokens / 1000)}k tokens`;
    return `${status} in ${seconds(runtimeMs)}${tokens}${partial ? ", partial output" : ""}`;
}

type Details = Pick<JobResult, "status" | "runtimeMs" | "partial" | "error"> & {
    id: string;
    profile: string;
    task: string;
    totalTokens?: number;
    location: string;
    preview: string;
};

export function prepareResultMessage(result: JobResult, dir: string) {
    const {
        job: { id, profile, task },
        status,
        runtimeMs,
        partial,
        error,
        text,
        usage,
    } = result;
    const body = error ? `Error: ${error}\n\n${text}` : text;
    const location = save(dir, id, text || error || "");
    const preview =
        body.length > 16384
            ? body.slice(0, 16384).replace(/[\uD800-\uDBFF]$/, "") +
              "\n\n[truncated; read the full output file]"
            : body;
    const details = {
        id,
        profile,
        task,
        status,
        runtimeMs,
        partial,
        totalTokens: usage?.totalTokens,
        error,
        location,
        preview,
    };
    const content =
        `[${id}] ${summary(details)}\nTask: ${task}\nFull output: ${location}\n\n${preview}`.trimEnd();
    return { content, details };
}

// Only background completions need a renderer; blocking calls use Pi's native tool preview.
export const renderResultMessage: MessageRenderer<Details> = (
    { details },
    { expanded, outputPad, keyHint },
    theme,
) => {
    if (!details?.id) return undefined;
    const { id, status, task, preview, location } = details;
    const ok = status === "completed";
    const icon = theme.fg(ok ? "success" : "error", ok ? "✓" : status === "timed_out" ? "⏱" : "✗");
    const box = new Box(outputPad, 1, (text) =>
        theme.bg(ok ? "toolSuccessBg" : "toolErrorBg", text),
    );
    box.addChild(
        new Text(
            `${icon} ${theme.fg("toolTitle", theme.bold(`[${id}]`))} ${theme.fg("dim", summary(details))}`,
            0,
            0,
        ),
    );
    if (expanded) {
        box.addChild(
            new Text(
                `${theme.fg("muted", "Task:")} ${task}\n${theme.fg("muted", "Full output:")} ${location}`,
                0,
                0,
            ),
        );
        if (preview) {
            box.addChild(new Spacer(1));
            box.addChild(new Markdown(preview, 0, 0, getMarkdownTheme()));
        }
    } else {
        const line = task.replace(/\s+/g, " ").trim();
        const short = line.length > 120 ? `${line.slice(0, 117)}...` : line;
        box.addChild(
            new Text(
                `${theme.fg("dim", `Task: ${short}`)} (${keyHint("app.tools.expand", "to expand")})`,
                0,
                0,
            ),
        );
    }
    return box;
};
