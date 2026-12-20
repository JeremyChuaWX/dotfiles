import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventBus, type EventBus } from "@earendil-works/pi-coding-agent";
import {
    ACTIVITY_OBSERVE_CHANNEL,
    createActivityProvider,
    type ActivityUpdate,
} from "./activity.ts";

function observe(bus: EventBus) {
    const updates: ActivityUpdate[] = [];
    const controller = new AbortController();
    bus.emit(ACTIVITY_OBSERVE_CHANNEL, {
        onActivity: (update: ActivityUpdate) => updates.push(update),
        signal: controller.signal,
    });
    return { updates, controller };
}

describe("activity provider", () => {
    it("replays current state to late observers and notifies earlier ones on start", () => {
        const bus = createEventBus();
        const provider = createActivityProvider(bus, "jobs");
        const early = observe(bus);
        assert.deepEqual(early.updates, []);
        provider.start("s1");
        assert.deepEqual(early.updates, [{ source: "jobs", sessionId: "s1", active: false }]);
        provider.set("s1", true);
        const late = observe(bus);
        assert.deepEqual(late.updates, [{ source: "jobs", sessionId: "s1", active: true }]);
    });

    it("notifies only on transitions of the bound session", () => {
        const bus = createEventBus();
        const provider = createActivityProvider(bus, "jobs");
        const { updates } = observe(bus);
        provider.set("s1", true); // No session bound yet.
        provider.start("s1");
        provider.set("other", true);
        provider.set("s1", false);
        provider.set("s1", true);
        provider.set("s1", true);
        assert.deepEqual(
            updates.map((update) => update.active),
            [false, true],
        );

        // Rebinding reports the new session inactive; the old session's updates are inert.
        provider.start("s2");
        provider.set("s1", true);
        assert.deepEqual(updates.at(-1), { source: "jobs", sessionId: "s2", active: false });
        assert.equal(updates.length, 3);
    });

    it("projects task lists lazily, independent of busy state, without sharing mutable data", () => {
        const bus = createEventBus();
        let reads = 0;
        const tasks = [{ id: "1", label: "one", startedAt: 1 }];
        const provider = createActivityProvider(bus, "tasks", () => {
            reads++;
            return tasks.slice();
        });
        provider.start("s");
        provider.set("s", false);
        assert.equal(reads, 0);
        const first = observe(bus);
        assert.deepEqual(first.updates[0].tasks, tasks);
        first.updates[0].tasks!.pop();
        const second = observe(bus);
        assert.deepEqual(second.updates[0].tasks, tasks);
        provider.set("s", false);
        assert.equal(second.updates.length, 1);
        tasks.push({ id: "2", label: "two", startedAt: 2 });
        provider.set("s", false);
        assert.deepEqual(second.updates[1].tasks, tasks);
        first.controller.abort();
        second.controller.abort();
        const before = reads;
        provider.set("s", true);
        assert.equal(reads, before);
    });

    it("ignores malformed registrations and already-aborted signals", () => {
        const bus = createEventBus();
        const provider = createActivityProvider(bus, "jobs");
        provider.start("s1");
        const calls: unknown[] = [];
        const aborted = new AbortController();
        aborted.abort();
        for (const payload of [
            undefined,
            null,
            42,
            {},
            { onActivity: "nope", signal: new AbortController().signal },
            { onActivity: () => calls.push(1) },
            { onActivity: () => calls.push(1), signal: {} },
            { onActivity: () => calls.push(1), signal: aborted.signal },
        ])
            bus.emit(ACTIVITY_OBSERVE_CHANNEL, payload);
        provider.set("s1", true);
        assert.deepEqual(calls, []);
    });

    it("stops notifying aborted observers and everything after dispose", () => {
        const bus = createEventBus();
        const provider = createActivityProvider(bus, "jobs");
        provider.start("s1");
        const first = observe(bus);
        const second = observe(bus);
        first.controller.abort();
        provider.set("s1", true);
        assert.equal(first.updates.length, 1);
        assert.equal(second.updates.length, 2);

        provider.dispose();
        provider.dispose();
        provider.start("s2");
        provider.set("s2", true);
        assert.equal(second.updates.length, 2);
        assert.deepEqual(observe(bus).updates, []);
    });
});
