import assert from "node:assert/strict";
import { it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import statusline from "./index.ts";

type Handler = (...args: any[]) => any;

it("registers only a single-line footer", async () => {
    const handlers = new Map<string, Handler>();
    let factory: Handler | undefined;
    statusline({
        on(event: string, handler: Handler) {
            handlers.set(event, handler);
        },
        getThinkingLevel: () => "high",
    } as unknown as ExtensionAPI);
    let reads = 0;
    let leaf: string | null = null;
    const ctx = {
        mode: "tui",
        sessionManager: { getCwd: () => "/work", getLeafId: () => leaf },
        getContextUsage: () => ({ tokens: [1500, 3000, 4500, null, 0][reads++] }),
        model: { id: "test-model", reasoning: true },
        ui: {
            setFooter(value: Handler) {
                factory = value;
            },
        },
    };
    await handlers.get("session_start")!(
        {},
        { mode: "rpc", ui: { setFooter: () => assert.fail("no headless footer") } },
    );
    await handlers.get("session_start")!({}, ctx);
    assert.ok(factory);
    let disposed = false;
    const footer = factory(
        { requestRender() {} },
        { fg: (_: string, text: string) => text },
        {
            getGitBranch: () => "main",
            onBranchChange: () => () => {
                disposed = true;
            },
        },
    );
    try {
        assert.deepEqual(footer.render(120), ["/work | main | 1.5k | test-model high"]);
        assert.ok(footer.render(30).every((line: string) => visibleWidth(line) <= 30));
        assert.equal(reads, 1);
        leaf = "next";
        assert.deepEqual(footer.render(120), ["/work | main | 3.0k | test-model high"]);
        ctx.model = { id: "other", reasoning: false };
        assert.deepEqual(footer.render(120), ["/work | main | 4.5k | other"]);
        assert.equal(reads, 3);
        leaf = "checkpoint";
        assert.deepEqual(footer.render(120), ["/work | main | — | other"]);
        leaf = "empty";
        assert.deepEqual(footer.render(120), ["/work | main | 0.0k | other"]);
    } finally {
        footer.dispose();
    }
    assert.equal(disposed, true);
});
