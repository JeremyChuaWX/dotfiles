import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ActivityUpdate } from "../lib/activity.ts";
import monitor from "./index.ts";

type Handler = (...args: any[]) => any;
async function setup(t: TestContext) {
    const cwd = await mkdtemp(join(tmpdir(), "pi-monitor-"));
    const handlers = new Map<string, Handler>();
    const events = new EventEmitter();
    const messages: string[] = [];
    const options: unknown[] = [];
    const tools = ["bash"];
    const sourceInfo = { source: "builtin" };
    let execute: Handler;
    const bus = createEventBus();
    monitor({
        events: bus,
        on(name: string, handler: Handler) {
            handlers.set(name, handler);
        },
        registerTool(tool: any) {
            execute = tool.execute;
        },
        getActiveTools: () => tools,
        getAllTools: () => [{ name: "bash", sourceInfo }],
        sendMessage(message: any, opts: unknown) {
            assert.equal(message.customType, "monitor");
            assert.equal(message.display, true);
            messages.push(message.content);
            options.push(opts);
            events.emit("push", message.content);
        },
    } as unknown as ExtensionAPI);
    const ctx = {
        cwd,
        sessionManager: { getSessionId: () => "test" },
        ui: { notify: (message: string) => events.emit("warning", message) },
    };
    const lifecycle = (name: string) => handlers.get(name)!({}, ctx);
    const run = (params: object, signal?: AbortSignal) =>
        execute("call", params, signal, undefined, ctx);
    const next = (event = "push") =>
        once(events, event, { signal: AbortSignal.timeout(5000) }).then(([text]) => text as string);
    const list = async () => (await run({ action: "list" })).content[0].text;
    t.after(async () => {
        await lifecycle("session_shutdown");
        await rm(cwd, { recursive: true, force: true });
    });
    await lifecycle("session_start");
    return { run, list, next, lifecycle, messages, options, ctx, tools, sourceInfo, bus };
}

it("exposes passive tasks to late observers without revealing commands", async (t) => {
    const m = await setup(t);
    const { details } = await m.run({ command: "sleep 60", description: "CI" });
    const updates: ActivityUpdate[] = [];
    m.bus.emit("pi.activity.observe", {
        signal: t.signal,
        onActivity: (state: ActivityUpdate) => updates.push(state),
    });
    assert.equal(updates[0].active, false);
    assert.equal(updates[0].tasks?.[0].label, "CI");
    assert.doesNotMatch(JSON.stringify(updates), /sleep/);
    await m.run({ action: "stop", id: details.id });
    assert.deepEqual(updates[1], { source: "monitors", sessionId: "test", active: false });
});

it("pushes one event per line, including the final fragment, without stderr", async (t) => {
    const m = await setup(t);
    const warning = m.next("warning");
    const { details } = await m.run({
        command: `echo diagnostic >&2; (exit 7); rc=$?; if [ $rc -ne 0 ]; then echo "status=$rc"; fi; printf 'second\\r\\n\\nsecond\\nlast'; exit 7`,
    });
    assert.match(await warning, /diagnostic/);
    assert.deepEqual(
        m.messages.map((text) => text.split("\n").at(-1)),
        ["status=7", "second", "second", "last"],
    );
    for (const message of m.messages) {
        assert.ok(message.includes(details.id));
        assert.doesNotMatch(message, /diagnostic/);
    }
    for (const options of m.options)
        assert.deepEqual(options, { deliverAs: "steer", triggerTurn: true });
    assert.equal(await m.list(), "No active monitors.");
});

it("pushes complete lines before exit; stop kills the group and discards partial output", async (t) => {
    const m = await setup(t);
    const push = m.next();
    const parent = new AbortController();
    const { details } = await m.run(
        { description: "watch", command: `sleep 60 & printf '%s %s\\npartial' "$$" "$!"; wait` },
        parent.signal,
    );
    parent.abort(); // Starting tool has already handed off the monitor.
    assert.equal(await m.list(), `${details.id} watch`);
    const event = await push;
    assert.doesNotMatch(event, /partial/);
    const [, shell, descendant] = event.match(/(\d+) (\d+)$/)!;
    await m.run({ action: "stop", id: details.id });
    assert.equal(await m.list(), "No active monitors.");
    assert.equal(m.messages.length, 1);
    // The shell's close event can precede the OS reaping its orphaned child.
    await t.waitFor(() => {
        for (const pid of [shell, descendant])
            assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
        return true;
    });
});

it("bounds incomplete output, deadlines and active jobs without manufacturing events", async (t) => {
    const m = await setup(t);
    let warning = m.next("warning");
    await m.run({ command: `printf 'valid\\n%05000d' 1; sleep 60` });
    assert.match(await warning, /output limit/);
    assert.equal(m.messages.length, 1);
    assert.match(m.messages.pop()!, /valid$/);
    warning = m.next("warning");
    await m.run({ command: "sleep 60", timeout: 1 });
    assert.match(await warning, /timed out/);
    await m.lifecycle("session_tree");
    for (let i = 0; i < 4; i++) await m.run({ command: "printf stale; sleep 60" });
    await assert.rejects(m.run({ command: "echo refused" }), /Already running/);
    await m.lifecycle("session_shutdown");
    await assert.rejects(m.list(), /unavailable/);
    await m.lifecycle("session_start");
    assert.equal(await m.list(), "No active monitors.");
    assert.deepEqual(m.messages, []);
});

it("stops a noisy command at 20 individual events without scheduling a batch", async (t) => {
    const m = await setup(t);
    const warning = m.next("warning");
    await m.run({ command: `printf '%s\\n' {1..100}; sleep 60` });
    assert.match(await warning, /event limit/);
    assert.equal(m.messages.length, 20);
    assert.match(m.messages.at(-1)!, /\n20$/);
});

it("rejects unavailable or replaced Bash, cancellation, bad parameters and spawn failures", async (t) => {
    const m = await setup(t);
    const start = { command: "echo forbidden" };
    await assert.rejects(m.run({}), /command is required/);
    await assert.rejects(m.run({ action: "stop", id: "stale" }), /Unknown/);
    await assert.rejects(m.run(start, AbortSignal.abort()), /cancelled/);
    m.tools.pop();
    await assert.rejects(m.run(start), /built-in Bash/);
    m.tools.push("bash");
    m.sourceInfo.source = "extension";
    await assert.rejects(m.run(start), /built-in Bash/);
    m.sourceInfo.source = "builtin";
    m.ctx.cwd += "/missing";
    await assert.rejects(m.run(start), { code: "ENOENT" });
    assert.deepEqual(m.messages, []);
});
