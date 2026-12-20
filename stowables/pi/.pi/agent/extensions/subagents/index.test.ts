import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { createEventBus, initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import subagents from "./index.ts";
import { ACTIVITY_OBSERVE_CHANNEL, type ActivityUpdate } from "../lib/activity.ts";
import { Manager } from "./manager.ts";
import type { JobConfig, RunResult, Runner } from "./protocol.ts";

type Handler = (...args: any[]) => any;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const done = (text = "## Finding\n\nFound it."): RunResult => ({
    text,
    partial: false,
    usage: { input: 3000, output: 2000, totalTokens: 5000, cost: 0 },
});

async function setup(t: TestContext, customRun?: Runner, { startSession = true } = {}) {
    const handlers = new Map<string, Handler>();
    const tools = new Map<string, { execute: Handler; renderResult?: Handler }>();
    const renderers = new Map<string, Handler>();
    const sent: Array<{ message: any; options: any }> = [];
    const events = createEventBus();
    const started: Array<{
        config: JobConfig;
        signal: AbortSignal;
        resolve: (r: RunResult) => void;
        reject: (e: Error) => void;
    }> = [];
    const run: Runner =
        customRun ??
        ((config, signal) =>
            new Promise((resolve, reject) => {
                started.push({ config, signal, resolve, reject });
                signal.addEventListener("abort", () => reject(new Error("aborted")), {
                    once: true,
                });
            }));
    // No provider, context-projection or ledger API is needed.
    const pi = {
        on(event: string, handler: Handler) {
            handlers.set(event, handler);
        },
        registerTool(tool: any) {
            tools.set(tool.name, tool);
        },
        registerMessageRenderer(type: string, renderer: Handler) {
            renderers.set(type, renderer);
        },
        sendMessage(message: any, options: any) {
            sent.push({ message, options });
        },
        events,
    } as unknown as ExtensionAPI;
    const sessionId = `subagent-extension-test-${process.pid}-${Math.random()}`;
    const resultDir = path.join(os.tmpdir(), "pi-subagents", sessionId);
    const ctx = {
        cwd: "/work",
        mode: "rpc",
        model: undefined,
        sessionManager: { getSessionId: () => sessionId },
        modelRegistry: { find: () => undefined },
    };
    subagents(pi, { createRunner: () => run });
    t.after(async () => {
        await handlers.get("session_shutdown")!({}, ctx);
        fs.rmSync(resultDir, { recursive: true, force: true });
    });
    if (startSession) await handlers.get("session_start")!({}, ctx);
    const execute = (name: string, signal?: AbortSignal): Promise<any> =>
        tools
            .get(name)!
            .execute("call_1", { task: "inspect it", cwd: "src" }, signal, undefined, ctx);
    /** Registers an activity observer the way another extension would, from its own session_start. */
    const observe = () => {
        const updates: ActivityUpdate[] = [];
        const controller = new AbortController();
        pi.events.emit(ACTIVITY_OBSERVE_CHANNEL, {
            onActivity: (update: ActivityUpdate) => updates.push(update),
            signal: controller.signal,
        });
        return { updates, controller };
    };
    return { handlers, tools, renderers, sent, events, started, ctx, sessionId, execute, observe };
}

describe("subagent execution modes", () => {
    it("blocks explorers and returns findings directly, with bounded text and full output on disk", async (t) => {
        const ext = await setup(t);
        let settled = false;
        const pending = ext.execute("explorer").then((result) => {
            settled = true;
            return result;
        });
        await flush();
        assert.equal(settled, false);
        assert.equal(ext.started.length, 1);
        assert.equal(ext.started[0].config.cwd, "/work/src");
        assert.equal(ext.sent.length, 0);
        const snapshots = t.mock.method(Manager.prototype, "list");
        const { updates } = ext.observe();
        assert.equal(updates[0].tasks?.[0]?.id, "explorer_1");
        assert.equal(snapshots.mock.callCount(), 0, "late observers reuse the last snapshot");
        const listed = await ext.tools.get("subagent_list")!.execute("list", {});
        assert.match(listed.content[0].text, /explorer_1.*running/);

        const text = "Explorer finding\n" + "x".repeat(20_000);
        ext.started[0].resolve(done(text));
        const result = await pending;
        assert.match(result.content[0].text, /Explorer finding/);
        assert.match(result.content[0].text, /truncated/);
        assert.equal(result.details.status, "completed");
        assert.equal(fs.readFileSync(result.details.location, "utf8"), text);
        assert.equal(ext.sent.length, 0);
        assert.equal(updates.at(-1)?.active, false);
        assert.equal(snapshots.mock.callCount(), 2, "explicit list and completion only");
    });

    it("uses Pi's built-in tool renderer and registers custom rendering only for background messages", async (t) => {
        const ext = await setup(t);
        assert.equal(ext.tools.get("explorer")!.renderResult, undefined);
        assert.equal(ext.tools.get("worker")!.renderResult, undefined);
        assert.deepEqual([...ext.renderers.keys()], ["subagent-result"]);
    });

    it("returns worker acknowledgements immediately and injects their completed results once", async (t) => {
        const ext = await setup(t);
        const parent = new AbortController();
        const spawned = await ext.execute("worker", parent.signal);
        assert.match(spawned.content[0].text, /Started worker_1/);
        assert.equal(spawned.details.id, "worker_1");
        assert.equal(ext.sent.length, 0);
        parent.abort(); // Background lifetime is independent of the parent tool invocation.
        assert.equal(ext.started[0].signal.aborted, false);
        ext.started[0].resolve(done());
        await flush();
        assert.equal(ext.sent.length, 1);
        const [{ message, options }] = ext.sent;
        assert.equal(message.customType, "subagent-result");
        assert.equal(message.display, true);
        assert.match(message.content, /Found it/);
        assert.equal(fs.readFileSync(message.details.location, "utf8"), done().text);
        assert.deepEqual(options, { deliverAs: "steer", triggerTurn: true });

        initTheme("dark", false);
        const theme = {
            fg: (_: string, text: string) => text,
            bg: (_: string, text: string) => text,
            bold: (text: string) => text,
        };
        const renderer = ext.renderers.get("subagent-result")!;
        const original = JSON.stringify(message);
        const render = (expanded: boolean) =>
            renderer(
                message,
                {
                    expanded,
                    outputPad: 1,
                    keyHint: (id: string, description: string) => {
                        assert.equal(id, "app.tools.expand");
                        return `ctrl+o ${description}`;
                    },
                },
                theme,
            )
                .render(120)
                .join("\n");
        const collapsed = render(false);
        const expanded = render(true);
        assert.match(collapsed, /worker_1/);
        assert.doesNotMatch(collapsed, /Found it/);
        assert.match(expanded, /Found it/);
        assert.match(collapsed, /to expand/);
        assert.equal(render(false), collapsed);
        assert.equal(JSON.stringify(message), original);
    });

    it("routes mixed explorer/worker completions independently", async (t) => {
        const ext = await setup(t);
        const explorer = ext.execute("explorer");
        await ext.execute("worker");
        ext.started[1].resolve(done("worker output"));
        await flush();
        assert.equal(ext.sent.length, 1);
        assert.match(ext.sent[0].message.content, /worker output/);
        ext.started[0].resolve(done("explorer output"));
        assert.match((await explorer).content[0].text, /explorer output/);
        assert.equal(ext.sent.length, 1);
    });

    it("aborts a blocking explorer with its parent and never injects a completion", async (t) => {
        const ext = await setup(t);
        const parent = new AbortController();
        const pending = ext.execute("explorer", parent.signal);
        parent.abort();
        await assert.rejects(pending, /cancelled/);
        assert.equal(ext.started[0].signal.aborted, true);
        await flush();
        assert.equal(ext.sent.length, 0);
        await assert.rejects(ext.execute("explorer", parent.signal), /cancelled before start/);
        assert.equal(ext.started.length, 1);
    });

    it("does not leave the parent blocked if a child ignores cancellation", async (t) => {
        const ext = await setup(t, () => new Promise(() => {}));
        const parent = new AbortController();
        const pending = ext.execute("explorer", parent.signal);
        parent.abort();
        await assert.rejects(pending, /cancelled/);
        // Exercise the bounded shutdown without waiting five real seconds.
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const shutdown = ext.handlers.get("session_shutdown")!({}, ext.ctx);
        t.mock.timers.tick(5000);
        await shutdown;
    });

    it("surfaces explorer failure as a tool error instead of a background message", async (t) => {
        const ext = await setup(t);
        const pending = ext.execute("explorer");
        ext.started[0].reject(new Error("model exploded"));
        await assert.rejects(pending, /model exploded/);
        assert.equal(ext.sent.length, 0);
    });

    it("handles a synchronous runner exception without leaving a blocking call pending", async (t) => {
        const ext = await setup(t, () => {
            throw new Error("setup failed");
        });
        await assert.rejects(ext.execute("explorer"), /setup failed/);
        assert.equal(ext.sent.length, 0);
    });

    it("cancels background workers silently and releases blocking callers on shutdown", async (t) => {
        const ext = await setup(t);
        const worker = await ext.execute("worker");
        await ext.tools.get("subagent_cancel")!.execute("cancel", { ids: [worker.details.id] });
        const pending = assert.rejects(ext.execute("explorer"), /cancelled/);
        await ext.handlers.get("session_shutdown")!({}, ext.ctx);
        await pending;
        assert.equal(ext.sent.length, 0);
    });
});

describe("activity provider", () => {
    it("replays the current session state to an observer on registration", async (t) => {
        const ext = await setup(t);
        const { updates } = ext.observe();
        assert.deepEqual(updates, [
            { source: "subagents", sessionId: ext.sessionId, active: false },
        ]);
    });

    it("reports nothing before session start, then the fresh inactive session", async (t) => {
        const ext = await setup(t, undefined, { startSession: false });
        const { updates } = ext.observe();
        assert.deepEqual(updates, []);
        await ext.handlers.get("session_start")!({}, ext.ctx);
        assert.deepEqual(updates, [
            { source: "subagents", sessionId: ext.sessionId, active: false },
        ]);
    });

    it("reports task changes even while busy, without publishing prompts", async (t) => {
        const ext = await setup(t);
        const { updates } = ext.observe();
        await ext.execute("worker");
        await ext.execute("worker");
        assert.deepEqual(
            updates.at(-1)?.tasks?.map((task) => task.id),
            ["worker_1", "worker_2"],
        );
        assert.doesNotMatch(JSON.stringify(updates), /inspect it/);
        for (const job of ext.started) job.resolve(done());
        await flush();
        assert.equal(updates.at(-1)?.tasks, undefined);
    });

    it("marks activity true while jobs are queued or running and false once all settle", async (t) => {
        const ext = await setup(t);
        const { updates } = ext.observe();
        const worker = await ext.execute("worker");
        assert.equal(updates.at(-1)?.active, true);

        // Exactly one update per transition: usage updates must not spam observers.
        const before = updates.length;
        ext.started[0].resolve(done());
        await flush();
        assert.equal(updates.length, before + 1);
        assert.equal(updates.at(-1)?.active, false);
        assert.equal(worker.details.id, "worker_1");
        // Activity outlives the handoff: the result was delivered before activity cleared.
        assert.equal(ext.sent.length, 1);
    });

    it("clears activity through cancellation and stops notifying aborted observers", async (t) => {
        const ext = await setup(t);
        const first = ext.observe();
        const second = ext.observe();
        const worker = await ext.execute("worker");
        assert.equal(first.updates.at(-1)?.active, true);
        first.controller.abort();
        await ext.tools.get("subagent_cancel")!.execute("cancel", { ids: [worker.details.id] });
        assert.equal(first.updates.at(-1)?.active, true);
        assert.equal(second.updates.at(-1)?.active, false);
        assert.equal(second.updates.filter((update) => update.active).length, 1);
    });

    it("isolates provider state from a throwing observer", async (t) => {
        const ext = await setup(t);
        ext.events.emit(ACTIVITY_OBSERVE_CHANNEL, {
            onActivity: () => {
                throw new Error("observer bug");
            },
            signal: new AbortController().signal,
        });
        const { updates } = ext.observe();
        await ext.execute("worker");
        assert.equal(updates.at(-1)?.active, true);
        ext.started[0].resolve(done());
        await flush();
        assert.equal(updates.at(-1)?.active, false);
    });

    it("replaces the tracked session without relabeling old jobs", async (t) => {
        const ext = await setup(t);
        const { updates } = ext.observe();
        await ext.execute("worker");
        assert.equal(updates.at(-1)?.active, true);

        // session_tree re-runs start(): the old manager is cancelled and a fresh one binds
        // to the same session id; activity must end up false, never relabeled from old jobs.
        await ext.handlers.get("session_tree")!({}, ext.ctx);
        assert.equal(updates.at(-1)?.active, false);
        assert.equal(updates.filter((update) => update.active).length, 1);
    });

    it("drops observers and ignores registrations after shutdown", async (t) => {
        const ext = await setup(t);
        const before = ext.observe();
        await ext.handlers.get("session_shutdown")!({}, ext.ctx);
        const count = before.updates.length;
        const after = ext.observe();
        assert.deepEqual(after.updates, []);
        assert.equal(before.updates.length, count);
    });
});
