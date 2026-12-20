import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
    contentText,
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
    InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
    compact,
    createAgentSession,
    DefaultResourceLoader,
    type ExtensionAPI,
    ModelRuntime,
    SessionManager,
    SettingsManager,
} from "@earendil-works/pi-coding-agent";
import stats from "./compaction-stats.ts";
import { childUsage } from "../extensions/subagents/subagent.ts";

const compare = process.env.PI_COMPARE_RETIRED === "1";
const marker = "EVIDENCE-7529";
const output = "tool output line\n".repeat(940) + marker;

// Only the explicit comparison needs a git checkout. Nothing goes into extensions/.
async function retired(cwd: string) {
    const base = "66ff2d34626bf71dc169453c850e0ed29f96bd73";
    await symlink(join(import.meta.dirname, "../node_modules"), join(cwd, "node_modules"));
    for (const file of ["lib/activity.ts", "async-compaction/index.ts"]) {
        const source = execFileSync("git", ["show", `${base}:./extensions/${file}`], {
            cwd: join(import.meta.dirname, ".."),
        });
        await mkdir(join(cwd, file, ".."), { recursive: true });
        await writeFile(join(cwd, file), source);
    }
    return (await import(join(cwd, "async-compaction/index.ts"))).default;
}

// Test representations at Pi's own cut. These are deliberately not production compactors.
function variant(mode: string) {
    return (pi: ExtensionAPI) => {
        pi.on("session_before_compact", async ({ preparation, signal }, ctx) => {
            const { previousSummary, messagesToSummarize, firstKeptEntryId, tokensBefore } =
                preparation;
            if (!ctx.model) return;
            if (mode === "stubs") {
                const lines = [previousSummary ?? ""];
                for (const m of [...messagesToSummarize, ...preparation.turnPrefixMessages]) {
                    if (m.role === "user") lines.push(contentText(m.content));
                    if (m.role === "toolResult") lines.push(`[omitted ${m.toolCallId}]`);
                }
                return {
                    compaction: { summary: lines.join("\n"), firstKeptEntryId, tokensBefore },
                };
            }
            const delta = await compact(
                { ...preparation, previousSummary: undefined },
                ctx.model,
                undefined,
                undefined,
                undefined,
                signal,
                undefined,
                (model, context, options) =>
                    ctx.modelRegistry.streamSimple(model, context, options),
            );
            if (previousSummary) delta.summary = `${previousSummary}\n${delta.summary}`;
            return { compaction: delta };
        });
    };
}

async function fixture(t: TestContext, mode: string) {
    const cwd = await mkdtemp(join(tmpdir(), "pi-compact-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const fake = fauxProvider({
        models: [{ id: "fixture", contextWindow: 50000, maxTokens: 2000 }],
    });
    const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        modelsStorePath: join(cwd, "models.json"),
        refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(fake.provider);
    const settingsManager = SettingsManager.inMemory({
        retry: { enabled: false },
        compaction: { enabled: true, keepRecentTokens: 5000, reserveTokens: 8000 },
    });
    const extensionFactories = [stats];
    if (mode === "retired") extensionFactories.push(await retired(cwd));
    if (mode === "delta" || mode === "stubs") extensionFactories.push(variant(mode));
    const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        settingsManager,
        extensionFactories,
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
        model: fake.getModel(),
        settingsManager,
        resourceLoader,
        tools: ["read"],
    });
    const errors: unknown[] = [];
    t.after(() => {
        session.dispose();
        assert.deepEqual(errors, []);
    });
    await session.bindExtensions({ mode: "rpc", onError: (err) => errors.push(err) });
    async function report() {
        const runner = session.extensionRunner;
        const command = runner.getCommand("compact-stats");
        assert.ok(command);
        let text = "";
        const ctx = runner.createCommandContext();
        await command.handler("", {
            ...ctx,
            ui: {
                ...ctx.ui,
                notify: (line) => {
                    text = line;
                },
            },
        });
        return text;
    }
    const summaries: string[] = [];
    await writeFile(join(cwd, "log"), output);
    let read = false;
    fake.setResponses(
        Array.from({ length: 100 }, () => async (context) => {
            const last = JSON.stringify(context.messages.at(-1));
            if (last.includes("<conversation>") || last.includes("# Conversation")) {
                summaries.push(last);
                if (compare) await delay(100);
                return fauxAssistantMessage(`checkpoint-${summaries.length}`);
            }
            if (read) {
                read = false;
                return fauxAssistantMessage(fauxToolCall("read", { path: "log" }), {
                    stopReason: "toolUse",
                });
            }
            return fauxAssistantMessage("ok");
        }),
    );
    async function step(prompt: string, tool = false) {
        read = tool;
        const start = performance.now();
        await session.prompt(prompt);
        await session.waitForIdle();
        assert.equal(session.getLastAssistantText(), "ok");
        return Math.round(performance.now() - start);
    }
    const cuts = () => manager.getBranch().filter((e) => e.type === "compaction");
    return {
        cwd,
        manager,
        session,
        step,
        report,
        summaries,
        cuts,
        calls: () => fake.state.callCount,
    };
}

for (const mode of compare ? ["native", "retired"] : ["native"]) {
    it(`${mode}: stop early, then cross the threshold`, { timeout: 15000 }, async (t) => {
        const f = await fixture(t, mode);
        const times = [];
        for (let i = 1; i <= 12; i++) {
            times.push(await f.step(`step-${i}:` + "x".repeat(16000)));
            if (i === 8) {
                assert.equal(f.summaries.length, mode === "native" ? 0 : 1);
                assert.equal(f.cuts().length, 0);
                if (compare) await delay(150); // Equal idle gap outside both timed runs.
            }
        }
        assert.equal(f.summaries.length, 1);
        assert.equal(f.cuts().length, 1);
        assert.equal(!!f.cuts()[0].fromHook, mode === "retired");
        if (mode === "native") {
            assert.match(await f.report(), /threshold: 1, \d+ ms total/);
            assert.match(await f.report(), /\d+ cached \/ \d+ input → \d+ cached \/ \d+ input/);
        }
        t.diagnostic(`summary chars ${f.summaries[0].length}; prompt→idle ms ${times.join(", ")}`);
    });
}

it("manual compaction remains native; counters contain no transcript", async (t) => {
    const f = await fixture(t, "native");
    assert.match(await f.report(), /^0 assistant messages/);
    for (let i = 0; i < 4; i++) await f.step("private".repeat(2000));
    await f.session.compact("private instruction");
    assert.match(f.summaries[0], /private instruction/);
    assert.ok(!f.cuts()[0].fromHook);
    await assert.rejects(f.session.compact(), /Already compacted/);
    const text = await f.report();
    assert.match(text, /manual: 1,/);
    assert.match(text, /manual failed: 1,/);
    assert.match(text, /→ pending/);
    assert.doesNotMatch(text, /private|checkpoint|Already compacted/);
});

for (const mode of ["native", "delta", "stubs"]) {
    it(`${mode}: repeated cuts with tool evidence`, { timeout: 15000 }, async (t) => {
        const f = await fixture(t, mode);
        const model = f.session.model!;
        let total = 0,
            summaries = 0;
        f.session.subscribe((event) => {
            const charge = childUsage(event, model);
            if (!charge) return;
            total += charge.usage.totalTokens;
            if (event.type === "compaction_end") {
                summaries++;
                assert.equal(charge.model, model.id);
                assert.equal(charge.provider, model.provider);
                assert.equal(childUsage({ ...event, aborted: true }, model), undefined);
                assert.equal(childUsage({ ...event, result: undefined }, model), undefined);
            }
        });
        for (let i = 1; i <= 23; i++) {
            const instruction = i === 1 ? "target blue" : i === 13 ? "instead target red" : "";
            await f.step(`read log ${i} ${instruction}`, true);
            if (i === 1) await writeFile(join(f.cwd, "log"), output.replace(marker, "superseded"));
        }
        const cuts = f.cuts();
        assert.equal(f.calls(), 23 * 2 + f.summaries.length, "account for every provider call");
        assert.ok(cuts.length >= 2);
        assert.equal(summaries, mode === "stubs" ? 0 : cuts.length);
        assert.equal(total, f.session.getSessionStats().tokens.total);
        t.diagnostic(`child charges ${total}, summary events ${summaries}`);
        assert.ok(cuts.every((c) => !!c.fromHook === (mode !== "native")));
        // Split spans require a history request AND a turn-prefix request.
        const history = f.summaries.filter((s) => s.includes("<conversation>"));
        assert.equal(history.length, mode === "stubs" ? 0 : cuts.length);
        if (mode !== "stubs")
            assert.match(history[0], /tool output line[\s\S]+characters truncated/);
        assert.ok(f.summaries.every((s) => !s.includes(marker)));
        assert.ok(!JSON.stringify(f.manager.buildSessionProjection().messages).includes(marker));
        const last = cuts.at(-1)!.summary;
        if (mode === "native") assert.match(history[1], /checkpoint-1/);
        else assert.ok(last.startsWith(cuts[0].summary));
        if (mode === "delta") assert.doesNotMatch(history[1], /checkpoint-1/);
        if (mode === "stubs") {
            assert.equal(f.summaries.length, 0);
            assert.match(last, /target blue[\s\S]+instead target red/);
            const id = last.match(/\[omitted ([^\]]+)\]/)?.[1];
            assert.ok(id);
            // Synthetic branch only, no cross-session index or model-assisted retrieval.
            const entry = f.manager
                .getBranch()
                .find(
                    (e) =>
                        e.type === "message" &&
                        e.message.role === "toolResult" &&
                        e.message.toolCallId === id,
                );
            assert.ok(entry?.type === "message" && entry.message.role === "toolResult");
            assert.ok(contentText(entry.message.content).slice(-100).includes(marker));
        }
        t.diagnostic(
            `cuts ${cuts.length}; summary calls ${f.summaries.length}; checkpoint chars ${cuts.map((c) => c.summary.length).join(", ")}`,
        );
    });
}
