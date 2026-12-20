import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type {
    ExtensionAPI,
    ExtensionToolContext,
    ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { WebOutput } from "./output.ts";
import registerSearch, { formatResults } from "./index.ts";

type AuthResult = Awaited<ReturnType<ExtensionToolContext["modelRegistry"]["getProviderAuth"]>>;

function setup(
    t: TestContext,
    options: {
        activeProvider?: string | null;
        auth?: () => Promise<AuthResult>;
        status?: number;
        response?: Response;
    } = {},
) {
    // Only mock credentials and fetch: tests never read real auth files or use the network.
    const requests: { url: string; headers: Headers; body: unknown }[] = [];
    const authenticated: string[] = [];
    const provider = options.activeProvider === undefined ? "openai" : options.activeProvider;
    const ctx = {
        model: provider ? { provider, id: "active-model" } : undefined,
        modelRegistry: {
            getProviderAuth: async (provider: string): Promise<AuthResult> => {
                authenticated.push(provider);
                return options.auth
                    ? options.auth()
                    : {
                          auth: {
                              apiKey: "pi-token",
                              headers: { "ChatGPT-Account-ID": "pi-account" },
                          },
                      };
            },
        },
    } as unknown as ExtensionToolContext;
    let tool: ToolDefinition | undefined;
    registerSearch(
        {
            on(name: string, handler: () => Promise<void>) {
                if (name === "session_shutdown") t.after(handler);
            },
            registerTool(value: ToolDefinition) {
                tool = value;
            },
        } as unknown as ExtensionAPI,
        async (input, init) => {
            requests.push({
                url: String(input),
                headers: new Headers(init?.headers),
                body: JSON.parse(String(init?.body)),
            });
            if (options.response) return options.response;
            return Response.json(
                { results: [{ title: "Result", url: "https://example.com" }] },
                { status: options.status ?? 200 },
            );
        },
    );
    assert.ok(tool);
    const registeredTool = tool;
    return {
        requests,
        authenticated,
        search: () =>
            registeredTool.execute(
                "search-test",
                { query: "test query" },
                undefined,
                undefined,
                ctx,
            ),
    };
}

it("uses Pi Codex legacy auth regardless of the active provider or model", async (t) => {
    for (const activeProvider of ["openai", "openai-codex", "anthropic", null]) {
        const f = setup(t, { activeProvider });
        const result = await f.search();
        assert.deepEqual(f.authenticated, ["openai-codex"]);
        assert.equal(f.requests[0].headers.get("Authorization"), "Bearer pi-token");
        assert.equal(f.requests[0].headers.get("ChatGPT-Account-ID"), "pi-account");
        assert.equal(f.requests[0].url, "https://chatgpt.com/backend-api/codex/alpha/search");
        assert.deepEqual((f.requests[0].body as { commands: unknown }).commands, {
            search_query: [{ q: "test query" }],
        });
        assert.match(JSON.stringify(result.content), /https:\/\/example.com/);
        assert.deepEqual(result.details, { truncated: false });
    }
});

it("derives the account header from the Pi access token when no header is supplied", async (t) => {
    const payload = Buffer.from(
        JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "jwt-account" } }),
    ).toString("base64url");
    const token = `test.${payload}.test`;
    const f = setup(t, { auth: async () => ({ auth: { apiKey: token } }) });
    await f.search();
    assert.equal(f.requests[0].headers.get("ChatGPT-Account-ID"), "jwt-account");
});

it("preserves Pi auth headers and skips null header values", async (t) => {
    const f = setup(t, {
        auth: async () => ({
            auth: {
                apiKey: "pi-token",
                headers: {
                    "ChatGPT-Account-ID": "pi-account",
                    "X-Test": "custom",
                    "X-Absent": null,
                },
            },
        }),
    });
    await f.search();
    assert.equal(f.requests[0].headers.get("X-Test"), "custom");
    assert.equal(f.requests[0].headers.has("X-Absent"), false);
});

it("resolves Pi credentials on every call rather than caching the access token", async (t) => {
    let version = 0;
    const f = setup(t, { auth: async () => ({ auth: { apiKey: `pi-token-${++version}` } }) });
    await f.search();
    await f.search();
    assert.deepEqual(
        f.requests.map(({ headers }) => headers.get("Authorization")),
        ["Bearer pi-token-1", "Bearer pi-token-2"],
    );
});

it("directs missing-login errors to Pi without falling back to another credential source", async (t) => {
    for (const auth of [undefined, { auth: {} }, { auth: { apiKey: " " } }]) {
        const f = setup(t, { auth: async () => auth });
        await assert.rejects(f.search(), /No Pi Codex legacy credentials.*\/login in Pi/);
        assert.equal(f.requests.length, 0);
    }
});

it("surfaces Pi auth refresh failures without making a search request", async (t) => {
    const f = setup(t, {
        auth: async () => {
            throw new Error("Refresh failed");
        },
    });
    await assert.rejects(f.search(), /web_search failed: Refresh failed/);
    assert.equal(f.requests.length, 0);
});

it("directs rejected authentication to Pi's login flow", async (t) => {
    for (const status of [401, 403]) {
        const f = setup(t, { status });
        await assert.rejects(
            f.search(),
            /authentication was rejected.*\/login in Pi.*Codex legacy/,
        );
    }
});

it("discards HTTP error bodies without reading them and keeps oversized source metadata out of details", async (t) => {
    const response = new Response("upstream failure", { status: 502 });
    const read = t.mock.method(response, "text");
    await assert.rejects(setup(t, { response }).search(), /HTTP 502/);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(response.bodyUsed, true);
    const oversized = Response.json({
        results: [{ title: "x".repeat(220000), url: "https://example.com" }],
    });
    const result = await setup(t, { response: oversized }).search();
    assert.ok(JSON.stringify(result.details).length < 512);
    assert.match(JSON.stringify(result.content), /Output truncated/);
});

it("preserves prose and maps only known, deduplicated source references", () => {
    const results = Array.from({ length: 12 }, (_, i) => ({
        url: `https://example.com/${i}`,
        ref_id: `turn0search${i}`,
    }));
    results[11].url = results[0].url;
    const text = formatResults({
        results,
        output: "Please cite this. Excited! \uE200cite\uE202turn0search0\uE202turn0search1\uE201 [turn0search11] [turn0search10]",
    });
    assert.match(text, /Please cite this\. Excited! \[1\] \[2\] \[1\]/);
    assert.doesNotMatch(text, /turn0search/);
    assert.equal(text.match(/https:\/\/example.com\//g)?.length, 10);
});

it("omits only exact snippets already in the answer and keeps source numbering", () => {
    const text = formatResults({
        output: "Exact evidence [turn0search2]",
        results: [
            { url: "https://a.test", snippet: "Exact evidence" },
            { url: "https://b.test", snippet: "Exact evidence!", ref_id: "turn0search2" },
        ],
    });
    assert.equal(
        text,
        "Exact evidence [2]\n\nSources:\n1. https://a.test\n2. https://b.test\n   Exact evidence!",
    );
});

it("bounds previews including their notices and keeps private complete output only for the session", async (t) => {
    const output = new WebOutput();
    t.after(() => output.cleanup());
    assert.deepEqual(await output.retain("small"), { text: "small", truncated: false });
    for (const text of ["a\n".repeat(3000), "🍊\n".repeat(12000), "🍊".repeat(15000)]) {
        const preview = await output.retain(text);
        assert.ok(preview.truncated && preview.fullOutputPath);
        assert.ok(
            Buffer.byteLength(preview.text) <= 51200 && preview.text.split("\n").length <= 2000,
        );
        assert.ok(preview.text.includes(preview.fullOutputPath));
        assert.equal(readFileSync(preview.fullOutputPath, "utf8"), text);
        assert.equal(statSync(preview.fullOutputPath).mode & 0o777, 0o600);
        assert.equal(statSync(dirname(preview.fullOutputPath)).mode & 0o777, 0o700);
    }
    const saved = await output.retain("x".repeat(60000));
    const pending = output.retain("y".repeat(60000));
    await output.cleanup();
    assert.ok(saved.fullOutputPath && !existsSync(saved.fullOutputPath));
    assert.equal((await pending).fullOutputPath, undefined);
    assert.match((await output.retain("x".repeat(60000))).text, /session closed/);
});

it("enforces per-result and aggregate limits even for concurrent writes", async (t) => {
    const output = new WebOutput();
    t.after(() => output.cleanup());
    const max = "x".repeat(10 * 1024 * 1024);
    assert.match((await output.retain(max + "a")).text, /per-result quota/);
    const results = await Promise.all(Array.from({ length: 6 }, () => output.retain(max)));
    assert.equal(results.filter((result) => result.fullOutputPath).length, 5);
    assert.match(results[5].text, /session quota/);
});
