import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const key = "PI_PROMPT_EDITOR_LAST_ASSISTANT_FILE";
const text = (message: AssistantMessage) =>
    message.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n")
        .trimEnd();

export default function promptEditorReference(pi: ExtensionAPI) {
    let dir: string | undefined;
    let previous: string | undefined;
    const write = (value: string) => {
        if (dir) writeFileSync(join(dir, "last.md"), value, { mode: 0o600 });
    };
    function restore(_event: unknown, ctx: ExtensionContext) {
        if (!dir) return;
        const branch = ctx.sessionManager.getBranch();
        for (let i = branch.length - 1; i >= 0; i--) {
            const entry = branch[i];
            if (entry.type !== "message" || entry.message.role !== "assistant") continue;
            const reply = text(entry.message);
            if (reply) return write(reply);
        }
        write("");
    }
    pi.on("session_start", (event, ctx) => {
        if (ctx.mode !== "tui") return;
        previous = process.env[key];
        dir = mkdtempSync(join(tmpdir(), "pi-prompt-"));
        process.env[key] = join(dir, "last.md");
        restore(event, ctx);
    });
    pi.on("session_tree", restore);
    pi.on("message_end", ({ message }) => {
        const reply = dir && message.role === "assistant" && text(message);
        if (reply) write(reply);
    });
    pi.on("session_shutdown", () => {
        if (!dir) return;
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
        rmSync(dir, { recursive: true, force: true });
        dir = undefined;
    });
}
