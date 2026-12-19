import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { ACTIVITY_OBSERVE_CHANNEL, type ActivityUpdate } from "../lib/activity.ts";
import asyncCompaction from "./index.ts";

// No network, live configuration, files from the user's sessions, or artificial timeouts for ordering.
async function fixture(t: TestContext, enabled = true) {
    const cwd = await mkdtemp(join(tmpdir(), "pi-summary-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const fake = fauxProvider({ models: [{ id: "fixture", contextWindow: 50000, maxTokens: 2000 }] });
    const release = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
    t.after(() => release.resolve(fauxAssistantMessage("late")));
    const finished = Promise.withResolvers<void>();
    const summaries: string[] = [];
    const updates: ActivityUpdate[] = [];
    const errors: unknown[] = [];
    let signal: AbortSignal | undefined;
    fake.setResponses(Array.from({ length: 24 }, () => async (context, options) => {
        const prompt = JSON.stringify(context.messages.at(-1));
        if (!prompt.includes("<conversation>")) return fauxAssistantMessage("ok");
        summaries.push(prompt);
        if (summaries.length > 1) return fauxAssistantMessage("native");
        signal = options?.signal;
        return release.promise;
    }));
    const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(cwd, "models.json"), refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(fake.provider);
    const model = fake.getModel();
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: {
        enabled, keepRecentTokens: 60000, modelOverrides: { [`${model.provider}/${model.id}`]: { keepRecentTokens: 5000, reserveTokens: 8000 } },
    } });
    const resourceLoader = new DefaultResourceLoader({
        cwd, agentDir: cwd, settingsManager, extensionFactories: [asyncCompaction, pi => {
            pi.on("session_start", () => pi.events.emit(ACTIVITY_OBSERVE_CHANNEL, {
                signal: new AbortController().signal,
                onActivity(update: ActivityUpdate) {
                    if (!update.active && updates.at(-1)?.active) finished.resolve();
                    updates.push(update);
                },
            }));
        }],
        noExtensions: true, noContextFiles: true, noSkills: true, noThemes: true, noPromptTemplates: true,
    });
    await resourceLoader.reload();
    const manager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({ cwd, agentDir: cwd, sessionManager: manager, modelRuntime, model, settingsManager, resourceLoader });
    t.after(() => { session.dispose(); assert.deepEqual(errors, []); });
    await session.bindExtensions({ mode: "rpc", onError: error => errors.push(error) });
    let step = 0;
    async function advance(to: number) {
        while (step < to) {
            await session.prompt(`step-${++step}:` + "x".repeat(16000));
            await session.waitForIdle();
        }
    }
    await advance(8); // ~67%; summary is still held by the gate, but the foreground has settled.
    return { session, manager, summaries, advance, release, updates, finished: finished.promise, signal };
}

it("prepares once, adopts at a later turn, accounts once and keeps all suffix entries", { timeout: 10000 }, async t => {
    const f = await fixture(t);
    assert.equal(f.summaries.length, 1);
    assert.match(f.summaries[0], /step-6:/);
    assert.doesNotMatch(f.summaries[0], /step-7:/);
    assert.equal(f.updates.at(-1)?.tasks?.[0].label, "Preparing summary");
    await f.advance(9);
    f.release.resolve(fauxAssistantMessage("prepared"));
    await f.finished;
    assert.equal(f.updates.at(-1)?.active, false);
    assert.equal(f.manager.getBranch().some(e => e.type === "compaction"), false);
    await f.advance(10);
    const leaf = f.manager.getLeafEntry();
    assert.ok(leaf?.type === "compaction");
    assert.equal(leaf.summary, "prepared");
    assert.equal(leaf.usage, undefined);
    const usage = f.manager.getBranch().filter(e => e.type === "usage");
    assert.equal(usage.length, 1);
    assert.equal(usage[0].kind, "async_compaction");
    assert.ok(usage[0].usage.totalTokens > 0);
    assert.equal(f.summaries.length, 1);
    const visible = JSON.stringify(f.manager.buildSessionProjection().messages);
    assert.deepEqual(visible.match(/step-\d+:/g), ["step-7:", "step-8:", "step-9:", "step-10:"]);
    await f.advance(11);
    assert.equal(f.session.getLastAssistantText(), "ok");
});

it("disabled native compaction disables speculative requests", { timeout: 10000 }, async t => {
    const f = await fixture(t, false);
    await f.advance(11);
    assert.deepEqual(f.summaries, []);
});

it("a later context edit invalidates an otherwise ready summary", { timeout: 10000 }, async t => {
    const f = await fixture(t);
    f.release.resolve(fauxAssistantMessage("stale"));
    await f.finished;
    const user = f.manager.getBranch().find(e => e.type === "message" && e.message.role === "user");
    assert.ok(user);
    f.manager.appendContextEdit(user.id, { content: "updated" });
    await f.advance(10);
    assert.equal(f.manager.getBranch().some(e => e.type === "compaction"), false);
});

it("an incomplete summary falls back to native threshold compaction without retrying", { timeout: 10000 }, async t => {
    const f = await fixture(t);
    f.release.resolve(fauxAssistantMessage("partial", { stopReason: "length" }));
    await f.finished;
    await f.advance(11);
    const leaf = f.manager.getLeafEntry();
    assert.ok(leaf?.type === "compaction");
    assert.equal(leaf.summary, "native");
    assert.equal(f.summaries.length, 2);
    assert.equal(f.manager.getBranch().filter(e => e.type === "usage").length, 1);
});

it("a slow summary never blocks native compaction", { timeout: 10000 }, async t => {
    const f = await fixture(t);
    await f.advance(11);
    assert.equal(f.signal?.aborted, true);
    const leaf = f.manager.getLeafEntry();
    assert.ok(leaf?.type === "compaction");
    assert.equal(leaf.summary, "native");
    assert.equal(f.summaries.length, 2);
});

it("manual compaction aborts in-flight work and retains its own instructions", { timeout: 10000 }, async t => {
    const f = await fixture(t);
    assert.equal(f.signal?.aborted, false);
    const result = await f.session.compact("focus on the tests");
    assert.equal(f.signal?.aborted, true);
    assert.equal(result.summary, "native");
    assert.match(f.summaries[1], /focus on the tests/);
    f.release.resolve(fauxAssistantMessage("late"));
    await f.advance(9);
    assert.equal(f.manager.getBranch().some(e => e.type === "usage"), false);
});
