import assert from "node:assert/strict";
import { it } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Job } from "./protocol.ts";
import { createJobWidget } from "./ui.ts";

it("mounts the widget and runs its clock only while there are jobs", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 10000 });
    const clock = t.mock.method(globalThis, "setInterval");
    assert.equal(createJobWidget({ mode: "rpc" } as ExtensionContext), undefined);
    let renders = 0;
    let widget: { dispose(): void; render(width: number): string[] } | undefined;
    const update = createJobWidget({
        mode: "tui",
        ui: {
            setWidget(
                key: string,
                factory?: (...args: any[]) => typeof widget,
                options?: { placement: string },
            ) {
                assert.equal(key, "subagents");
                if (factory) assert.equal(options?.placement, "aboveEditor");
                widget?.dispose();
                widget = factory?.(
                    { requestRender: () => renders++ },
                    { fg: (_: string, text: string) => text },
                );
            },
        },
    } as unknown as ExtensionContext)!;
    const read = () => widget?.render(120) ?? [];
    const jobs: Job[] = [
        {
            id: "explorer_1",
            label: "Inspect",
            state: "running",
            createdAt: 5000,
            startedAt: 6000,
            totalTokens: 5000,
        },
        {
            id: "worker_1",
            label: "Implement",
            state: "queued",
            createdAt: 8000,
        },
    ];
    update([]);
    assert.equal(clock.mock.callCount(), 0);
    update(jobs);
    assert.deepEqual(read(), ["[explorer_1] running 4s 5.0k", "[worker_1] queued 2s 0"]);
    assert.ok(widget?.render(20).every((line) => visibleWidth(line) <= 20));
    update(jobs.slice(1));
    assert.equal(renders, 1);
    assert.equal(clock.mock.callCount(), 1);
    t.mock.timers.tick(1000);
    assert.equal(renders, 2);
    assert.deepEqual(read(), ["[worker_1] queued 3s 0"]);
    update([]);
    assert.deepEqual(read(), []);
    t.mock.timers.tick(2000);
    assert.equal(renders, 2);
    update(jobs);
    assert.equal(clock.mock.callCount(), 2);
    widget?.dispose();
    t.mock.timers.tick(2000);
    assert.equal(renders, 2);
});
