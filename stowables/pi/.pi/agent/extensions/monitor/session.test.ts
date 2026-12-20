import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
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
import monitor from "./index.ts";

it(
    "real Pi session: a script wakes an idle agent once, with no polling or network",
    { timeout: 10000 },
    async (t) => {
        const cwd = await mkdtemp(join(tmpdir(), "pi-monitor-session-"));
        t.after(() => rm(cwd, { recursive: true, force: true }));
        // No sleep or timing assumption: hold the script until the first prompt has settled.
        execFileSync("mkfifo", ["gate"], { cwd });
        const gate = await open(join(cwd, "gate"), constants.O_RDWR);
        t.after(() => gate.close());
        const fake = fauxProvider();
        fake.setResponses([
            fauxAssistantMessage(
                fauxToolCall("monitor", {
                    command: `read status < gate; if [ "$status" -ne 0 ]; then echo "build failed ($status)"; fi`,
                    timeout: 5,
                }),
                { stopReason: "toolUse" },
            ),
            fauxAssistantMessage("Watching"),
            (context) => fauxAssistantMessage(JSON.stringify(context.messages.at(-1)?.content)),
        ]);
        const modelRuntime = await ModelRuntime.create({
            credentials: new InMemoryCredentialStore(),
            modelsPath: null,
            modelsStorePath: join(cwd, "models.json"),
            refreshOnCreate: false,
        });
        modelRuntime.registerNativeProvider(fake.provider);
        const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
        const resourceLoader = new DefaultResourceLoader({
            cwd,
            agentDir: cwd,
            settingsManager,
            extensionFactories: [monitor],
            noExtensions: true,
            noContextFiles: true,
            noSkills: true,
            noThemes: true,
            noPromptTemplates: true,
        });
        await resourceLoader.reload();
        const { session } = await createAgentSession({
            cwd,
            agentDir: cwd,
            sessionManager: SessionManager.inMemory(cwd),
            modelRuntime,
            model: fake.getModel(),
            settingsManager,
            resourceLoader,
        });
        t.after(() => session.dispose());
        await session.bindExtensions({ mode: "rpc" });
        await session.prompt("Watch for build failures.");
        assert.equal(session.getLastAssistantText(), "Watching");
        assert.equal(fake.state.callCount, 2);
        const woke = Promise.withResolvers<void>();
        session.subscribe((event) => {
            if (event.type === "agent_end") woke.resolve();
        });
        await gate.write("7\n");
        await woke.promise;
        await session.waitForIdle();
        assert.match(session.getLastAssistantText()!, /build failed \(7\)/);
        assert.equal(fake.state.callCount, 3);
    },
);
