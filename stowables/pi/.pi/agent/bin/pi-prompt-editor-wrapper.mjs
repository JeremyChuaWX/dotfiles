#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const file = args.at(-1);
const marker = `# ------------------------ >8 ------------------------ ${randomUUID()}`;
const instruction = "# Everything above is reference only and will be ignored.";

function edit() {
    if (!file) throw new Error("expected Pi temp file path");
    const draft = readFileSync(file, "utf8");
    let reference = "";
    const path = process.env.PI_PROMPT_EDITOR_LAST_ASSISTANT_FILE;
    if (path) {
        try {
            reference = readFileSync(path, "utf8").trimEnd();
        } catch {
            /* Optional reference. */
        }
    }
    if (reference) writeFileSync(file, `${reference}\n\n${marker}\n${instruction}\n\n${draft}`);
    try {
        const result = spawnSync("nvim", args, {
            stdio: "inherit",
            shell: process.platform === "win32",
        });
        if (result.error) throw result.error;
        if (result.status !== 0)
            throw new Error(`nvim exited with ${result.signal ?? result.status}`);
        let edited = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
        if (reference) {
            const lines = edited.split("\n");
            const index = lines.findIndex((line) => line.trimEnd() === marker);
            if (index < 0) throw new Error("missing reference separator; keeping previous prompt");
            const body = lines.slice(index + 1);
            if (body[0]?.trimEnd() === instruction) body.shift();
            if (body[0] === "") body.shift();
            edited = body.join("\n");
        }
        writeFileSync(file, (edited.trim() ? edited : draft).replace(/\n$/, ""));
    } catch (error) {
        writeFileSync(file, draft);
        throw error;
    }
}

try {
    edit();
} catch (error) {
    console.error(`pi prompt editor wrapper: ${error.message}`);
    process.exitCode = 1;
}
