import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
    InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
    createAgentSession,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { ACTIVITY_OBSERVE_CHANNEL, type ActivityUpdate } from "../lib/activity.ts";
import asyncCompaction from "./index.ts";

// No network, live configuration, files from the user's sessions, or artificial timeouts for ordering.
async function fixture(
    t: TestContext,
    { enabled = true, reserveTokens = 8000, steps = 8, withFiles = false } = {},
) {
    const cwd = await mkdtemp(join(tmpdir(), "pi-summary-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const fake = fauxProvider({
        models: [{ id: "fixture", contextWindow: 50000, maxTokens: 2000 }],
    });
    const release = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
    t.after(() => release.resolve(fauxAssistantMessage("late")));
    const finished = Promise.withResolvers<void>();
    const summaries: string[] = [];
    const updates: ActivityUpdate[] = [];
    const errors: unknown[] = [];
    let signal: AbortSignal | undefined;
    if (withFiles) await writeFile(join(cwd, "input.txt"), "sample");
    fake.setResponses(
        Array.from({ length: 24 }, (_, i) => async (context, options) => {
            if (withFiles && i === 0)
                return fauxAssistantMessage(
                    [
                        fauxToolCall("read", { path: "input.txt" }),
                        fauxToolCall("write", { path: "output.txt", content: "hello" }),
                    ],
                    { stopReason: "toolUse" },
                );
            const prompt = JSON.stringify(context.messages.at(-1));
            if (!prompt.includes("<conversation>")) return fauxAssistantMessage("ok");
            summaries.push(prompt);
            if (summaries.length > 1) return fauxAssistantMessage("native");
            signal = options?.signal;
            return release.promise;
        }),
    );
    const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        modelsStorePath: join(cwd, "models.json"),
        refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(fake.provider);
    const model = fake.getModel();
    const settingsManager = SettingsManager.inMemory({
        retry: { enabled: false },
        compaction: {
            enabled,
            keepRecentTokens: 60000,
            modelOverrides: {
                [`${model.provider}/${model.id}`]: { keepRecentTokens: 5000, reserveTokens },
            },
        },
    });
    const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        settingsManager,
        extensionFactories: [
            asyncCompaction,
            (pi) => {
                pi.on("session_start", () =>
                    pi.events.emit(ACTIVITY_OBSERVE_CHANNEL, {
                        signal: new AbortController().signal,
                        onActivity(update: ActivityUpdate) {
                            if (!update.active && updates.at(-1)?.active) finished.resolve();
                            updates.push(update);
                        },
                    }),
                );
            },
        ],
        noExtensions: true,
        noContextFiles: true,
        noSkills: true,
        noThemes: true,
        noPromptTemplates: true,
    });
    await resourceLoader.reload();
    const manager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
        cwd,
        agentDir: cwd,
        sessionManager: manager,
        modelRuntime,
        model,
        settingsManager,
        resourceLoader,
    });
    t.after(() => {
        session.dispose();
        assert.deepEqual(errors, []);
    });
    await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error) });
    let step = 0;
    async function advance(to: number) {
        while (step < to) {
            await session.prompt(`step-${++step}:` + "x".repeat(16000));
            await session.waitForIdle();
        }
    }
    await advance(steps); // By default ~67%; the summary is gated, but the foreground has settled.
    return {
        session,
        manager,
        summaries,
        advance,
        release,
        updates,
        finished: finished.promise,
        signal,
        cwd,
        fake,
    };
}

it(
    "prepares once, adopts at a later turn, accounts once and keeps all suffix entries",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t);
        assert.equal(f.summaries.length, 1);
        assert.match(f.summaries[0], /step-6:/);
        assert.doesNotMatch(f.summaries[0], /step-7:/);
        assert.equal(f.updates.at(-1)?.tasks?.[0].label, "Preparing summary");
        await f.advance(9);
        f.release.resolve(fauxAssistantMessage("prepared"));
        await f.finished;
        assert.equal(f.updates.at(-1)?.active, false);
        assert.equal(
            f.manager.getBranch().some((e) => e.type === "compaction"),
            false,
        );
        await f.advance(10);
        const leaf = f.manager.getLeafEntry();
        assert.ok(leaf?.type === "compaction");
        assert.equal(leaf.summary, "prepared");
        assert.equal(leaf.usage, undefined);
        const usage = f.manager.getBranch().filter((e) => e.type === "usage");
        assert.equal(usage.length, 1);
        assert.equal(usage[0].kind, "async_compaction");
        assert.ok(usage[0].usage.totalTokens > 0);
        assert.equal(f.summaries.length, 1);
        const visible = JSON.stringify(f.manager.buildSessionProjection().messages);
        assert.deepEqual(visible.match(/step-\d+:/g), [
            "step-7:",
            "step-8:",
            "step-9:",
            "step-10:",
        ]);
        await f.advance(11);
        assert.equal(f.session.getLastAssistantText(), "ok");
    },
);

it(
    "long preparation and adoption gaps do not request a preview every turn",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t);
        const previews = t.mock.method(f.session.extensionRunner, "emitBoundary");
        for (const stage of ["preparing", "ready"]) {
            if (stage === "ready") {
                f.release.resolve(fauxAssistantMessage("prepared"));
                await f.finished;
            }
            for (let i = 0; i < 4; i++) await f.session.prompt("short follow-up");
            assert.equal(previews.mock.callCount(), 0, stage);
        }
        await f.advance(10);
        assert.equal(previews.mock.callCount(), 1);
        assert.equal(f.summaries.length, 1);
        assert.equal(f.manager.getLeafEntry()?.type, "compaction");
    },
);

// Both batches cross 80% and Pi's 84% native threshold. In the parallel case neither result alone is enough.
for (const [step, lines, count] of [
    [9, 1450, 1],
    [8, 1100, 2],
] as const) {
    it(
        `adopts before native compaction and retains ${count === 1 ? "one result" : "both parallel results"}`,
        { timeout: 10000 },
        async (t) => {
            const f = await fixture(t);
            f.release.resolve(fauxAssistantMessage("prepared"));
            await f.finished;
            await f.advance(step);
            const calls = Array.from({ length: count }, (_, i) =>
                fauxToolCall("read", { path: `file-${i}` }),
            );
            await Promise.all(
                calls.map((_, i) =>
                    writeFile(join(f.cwd, `file-${i}`), "tool output line\n".repeat(lines)),
                ),
            );
            const before = f.fake.state.callCount;
            let next = "";
            f.fake.setResponses([
                fauxAssistantMessage(calls, { stopReason: "toolUse" }),
                (context) => {
                    next = JSON.stringify(context.messages);
                    return fauxAssistantMessage("done");
                },
            ]);
            await f.session.prompt("read the files");
            await f.session.waitForIdle();
            assert.equal(
                f.fake.state.callCount - before,
                2,
                "only the tool call and its continuation",
            );
            assert.equal(f.session.getLastAssistantText(), "done");
            assert.ok(next.includes("prepared") && next.includes("tool output line"));
            const messages = f.manager.buildSessionProjection().messages;
            const result = messages.findIndex((m) => m.role === "toolResult");
            const call = messages[result - 1];
            assert.ok(call?.role === "assistant");
            const ids = calls.map((c) => c.id).sort();
            assert.deepEqual(
                call.content
                    .filter((c) => c.type === "toolCall")
                    .map((c) => c.id)
                    .sort(),
                ids,
            );
            assert.deepEqual(
                messages
                    .filter((m) => m.role === "toolResult")
                    .map((m) => m.toolCallId)
                    .sort(),
                ids,
            );
        },
    );
}

it(
    "does not start a speculative summary after the tool batch has already passed adoption",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t, { steps: 7 });
        // Assistant usage reaches ~67%, but the following result takes the turn to ~81%.
        await writeFile(join(f.cwd, "output"), "tool output line\n".repeat(1650));
        f.fake.setResponses([
            fauxAssistantMessage(fauxToolCall("read", { path: "output" }), {
                stopReason: "toolUse",
            }),
            fauxAssistantMessage("done"),
        ]);
        await f.session.prompt("read the file " + "x".repeat(16000));
        await f.session.waitForIdle();
        assert.equal(f.session.getLastAssistantText(), "done");
        assert.ok((f.session.getContextUsage()?.percent ?? 0) >= 80);
        assert.ok(!f.updates.some((update) => update.active));
    },
);

it(
    "a second cycle updates the previous summary without resummarizing its discarded prefix",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t);
        f.release.resolve(fauxAssistantMessage("first checkpoint"));
        await f.finished;
        await f.advance(18);
        assert.equal(f.summaries.length, 2);
        assert.match(f.summaries[1], /first checkpoint/);
        assert.match(f.summaries[1], /step-7:/);
        assert.doesNotMatch(f.summaries[1], /step-6:/);
        const entries = f.manager.getBranch();
        assert.equal(
            entries.filter((e) => e.type === "usage" && e.kind === "async_compaction").length,
            2,
        );
        assert.equal(entries.filter((e) => e.type === "compaction" && e.fromHook).length, 2);
    },
);

it(
    "keeps native file lists through repeated checkpoints even when the model omits paths",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t, { withFiles: true });
        f.release.resolve(fauxAssistantMessage("checkpoint"));
        await f.finished;
        await f.advance(18);
        const checkpoints = f.manager.getBranch().filter((e) => e.type === "compaction");
        assert.equal(checkpoints.length, 2);
        for (const entry of checkpoints) {
            assert.ok(entry.fromHook);
            assert.deepEqual(entry.details, {
                readFiles: ["input.txt"],
                modifiedFiles: ["output.txt"],
            });
            assert.match(entry.summary, /<read-files>\ninput\.txt\n<\/read-files>/);
            assert.match(entry.summary, /<modified-files>\noutput\.txt\n<\/modified-files>/);
        }
    },
);

it(
    "does not adopt file lists alone when the model returns an empty summary",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t, { withFiles: true });
        f.release.resolve(fauxAssistantMessage("  "));
        await f.finished;
        await f.advance(11);
        const entry = f.manager.getBranch().find((e) => e.type === "compaction");
        assert.ok(entry && !entry.fromHook);
        assert.match(entry.summary, /output\.txt/);
    },
);

it("disabled native compaction disables speculative requests", { timeout: 10000 }, async (t) => {
    const f = await fixture(t, { enabled: false });
    await f.advance(11);
    assert.deepEqual(f.summaries, []);
});

it(
    "skips previews when the model's native reserve leaves no room for speculation",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t, { reserveTokens: 10000 });
        const previews = t.mock.method(f.session.extensionRunner, "emitBoundary");
        await f.advance(9);
        assert.equal(previews.mock.callCount(), 0);
        assert.deepEqual(f.summaries, []);
    },
);

it("a later context edit invalidates an otherwise ready summary", { timeout: 10000 }, async (t) => {
    const f = await fixture(t);
    f.release.resolve(fauxAssistantMessage("stale"));
    await f.finished;
    const user = f.manager
        .getBranch()
        .find((e) => e.type === "message" && e.message.role === "user");
    assert.ok(user);
    f.manager.appendContextEdit(user.id, { content: "updated" });
    await f.advance(10);
    assert.equal(
        f.manager.getBranch().some((e) => e.type === "compaction"),
        false,
    );
});

it(
    "an incomplete summary falls back to native threshold compaction without retrying",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t);
        f.release.resolve(fauxAssistantMessage("partial", { stopReason: "length" }));
        await f.finished;
        await f.advance(11);
        const leaf = f.manager.getLeafEntry();
        assert.ok(leaf?.type === "compaction");
        assert.equal(leaf.summary, "native");
        assert.equal(f.summaries.length, 2);
        assert.equal(f.manager.getBranch().filter((e) => e.type === "usage").length, 1);
    },
);

it("a slow summary never blocks native compaction", { timeout: 10000 }, async (t) => {
    const f = await fixture(t);
    await f.advance(11);
    assert.equal(f.signal?.aborted, true);
    const leaf = f.manager.getLeafEntry();
    assert.ok(leaf?.type === "compaction");
    assert.equal(leaf.summary, "native");
    assert.equal(f.summaries.length, 2);
});

it(
    "manual compaction aborts in-flight work and retains its own instructions",
    { timeout: 10000 },
    async (t) => {
        const f = await fixture(t);
        assert.equal(f.signal?.aborted, false);
        const result = await f.session.compact("focus on the tests");
        assert.equal(f.signal?.aborted, true);
        assert.equal(result.summary, "native");
        assert.match(f.summaries[1], /focus on the tests/);
        f.release.resolve(fauxAssistantMessage("late"));
        await f.advance(9);
        assert.equal(
            f.manager.getBranch().some((e) => e.type === "usage"),
            false,
        );
    },
);
