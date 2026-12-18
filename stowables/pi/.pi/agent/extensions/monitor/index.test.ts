import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
    monitor({
        on(name: string, handler: Handler) { handlers.set(name, handler); },
        registerTool(tool: any) { execute = tool.execute; },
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
    const ctx = { cwd, ui: { notify: (message: string) => events.emit("warning", message) } };
    const lifecycle = (name: string) => handlers.get(name)!({}, ctx);
    const run = (params: object, signal?: AbortSignal) => execute("call", params, signal, undefined, ctx);
    const next = (event = "push") => once(events, event, { signal: AbortSignal.timeout(5000) }).then(([text]) => text as string);
    const list = async () => (await run({ action: "list" })).content[0].text;
    t.after(async () => {
        await lifecycle("session_shutdown");
        await rm(cwd, { recursive: true, force: true });
    });
    await lifecycle("session_start");
    return { run, list, next, lifecycle, messages, options, ctx, tools, sourceInfo };
}

it("pushes a script's exit-code decision, batches stdout and keeps stderr out of context", async t => {
    const m = await setup(t);
    const push = m.next();
    const { details } = await m.run({ command: `echo diagnostic >&2; (exit 7); rc=$?; if [ $rc -ne 0 ]; then echo "status=$rc"; fi; printf 'second\\nlast'` });
    const event = await push;
    assert.ok(event.includes(details.id));
    assert.ok(event.endsWith("status=7\nsecond\nlast"));
    assert.doesNotMatch(event, /diagnostic/);
    assert.deepEqual(m.options, [{ deliverAs: "steer", triggerTurn: true }]);
    assert.equal(await m.list(), "No active monitors.");
});

it("pushes complete lines before exit; stop kills the group and discards partial output", async t => {
    const m = await setup(t);
    const push = m.next();
    const parent = new AbortController();
    const { details } = await m.run({ description: "watch", command: `sleep 60 & printf '%s %s\\npartial' "$$" "$!"; wait` }, parent.signal);
    parent.abort(); // Starting tool has already handed off the monitor.
    assert.equal(await m.list(), `${details.id} watch`);
    const event = await push;
    assert.doesNotMatch(event, /partial/);
    const [, shell, descendant] = event.match(/(\d+) (\d+)$/)!;
    await m.run({ action: "stop", id: details.id });
    assert.equal(await m.list(), "No active monitors.");
    assert.equal(m.messages.length, 1);
    for (const pid of [shell, descendant]) assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
});

it("bounds incomplete output, deadlines and active jobs without manufacturing events", async t => {
    const m = await setup(t);
    let warning = m.next("warning");
    await m.run({ command: `printf '%05000d' 1; sleep 60` });
    assert.match(await warning, /output limit/);
    warning = m.next("warning");
    await m.run({ command: "sleep 60", timeout: 1 });
    assert.match(await warning, /timed out/);
    await m.lifecycle("session_tree");
    for (let i = 0; i < 4; i++) await m.run({ command: "echo stale; sleep 60" });
    await assert.rejects(m.run({ command: "echo refused" }), /Already running/);
    await m.lifecycle("session_shutdown");
    await assert.rejects(m.list(), /unavailable/);
    await m.lifecycle("session_start");
    assert.equal(await m.list(), "No active monitors.");
    assert.deepEqual(m.messages, []);
});

it("rejects unavailable or replaced Bash, cancellation, bad parameters and spawn failures", async t => {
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
