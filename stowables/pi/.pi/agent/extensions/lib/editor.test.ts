import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import reference from "../prompt-editor-reference.ts";

const key = "PI_PROMPT_EDITOR_LAST_ASSISTANT_FILE";

it("keeps the editor reference in sync with the current branch and restores the environment", (t) => {
    const handlers = new Map<string, (...args: any[]) => void>();
    reference({
        on: (event: string, fn: () => void) => handlers.set(event, fn),
    } as unknown as ExtensionAPI);
    const previous = process.env[key];
    process.env[key] = "previous";
    t.after(() => {
        handlers.get("session_shutdown")!();
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
    });
    const reply = (text: string) => ({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text }] },
    });
    const rpc = {
        mode: "rpc",
        sessionManager: { getBranch: () => assert.fail("no headless branch reads") },
    };
    handlers.get("session_start")!({}, rpc);
    handlers.get("session_tree")!({}, rpc);
    handlers.get("message_end")!(reply("headless"));
    assert.equal(process.env[key], "previous");
    handlers.get("session_shutdown")!();
    const ctx = {
        mode: "tui",
        sessionManager: { getBranch: () => [reply("old"), reply("branch"), reply("")] },
    };
    handlers.get("session_start")!({}, ctx);
    const path = process.env[key]!;
    assert.equal(readFileSync(path, "utf8"), "branch");
    handlers.get("message_end")!(reply("latest"));
    handlers.get("message_end")!(reply(""));
    assert.equal(readFileSync(path, "utf8"), "latest");
    handlers.get("session_tree")!({}, ctx);
    assert.equal(readFileSync(path, "utf8"), "branch");
    handlers.get("session_shutdown")!();
    assert.equal(existsSync(path), false);
    assert.equal(process.env[key], "previous");
});

it("edits the draft only, restoring it on missing marker, empty edits or nvim failure", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-editor-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "draft.md");
    const previous = join(dir, "last.md");
    writeFileSync(
        previous,
        "reply\n# ------------------------ >8 ------------------------\nreference",
    );
    const wrapper = fileURLToPath(
        new URL("../../bin/pi-prompt-editor-wrapper.mjs", import.meta.url),
    );
    function run(script: string, status: number, expected: string) {
        writeFileSync(file, "draft");
        writeFileSync(
            join(dir, "nvim"),
            `#!/bin/sh\ngrep -q reference "$1" || exit 4\n${script}\n`,
            { mode: 0o700 },
        );
        const result = spawnSync(process.execPath, [wrapper, file], {
            env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, [key]: previous },
        });
        assert.equal(result.status, status, String(result.stderr));
        assert.equal(readFileSync(file, "utf8"), expected);
    }
    run('echo " edited" >> "$1"', 0, "draft edited");
    run('grep -v draft "$1" > "$1.tmp" && mv "$1.tmp" "$1"', 0, "draft");
    run('echo missing > "$1"', 1, "draft");
    run("exit 2", 1, "draft");
});
