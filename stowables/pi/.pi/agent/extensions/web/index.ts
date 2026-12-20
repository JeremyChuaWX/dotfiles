import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { WebOutput } from "./output.ts";

const endpoint = "https://chatgpt.com/backend-api/codex/alpha/search";
const parameters = Type.Object({
    query: Type.String({ minLength: 1, description: "Natural-language web search query." }),
});
type Source = { url: string; title?: string; snippet?: string };
const nonEmpty = (value: unknown) =>
    typeof value === "string" ? value.trim() || undefined : undefined;

function accountId(token: string) {
    try {
        const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
        return nonEmpty(claims?.["https://api.openai.com/auth"]?.chatgpt_account_id);
    } catch {
        return undefined;
    }
}

async function searchHeaders(ctx: ExtensionContext) {
    const { auth } = (await ctx.modelRegistry.getProviderAuth("openai-codex")) ?? {};
    const token = nonEmpty(auth?.apiKey);
    if (!token)
        throw new Error("No Pi Codex legacy credentials found. Use /login in Pi (openai-codex).");
    const headers = new Headers({ "User-Agent": "codex-cli/0.147.0-alpha.6.5" });
    for (const [key, value] of Object.entries(auth?.headers ?? {})) {
        if (value != null) headers.set(key, value);
    }
    const account = headers.get("ChatGPT-Account-ID") || accountId(token);
    if (account) headers.set("ChatGPT-Account-ID", account);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("Content-Type", "application/json");
    return headers;
}

export function formatResults(payload: { output?: unknown; results?: unknown }) {
    const sources: Source[] = [];
    const refs = new Map<string, number>();
    for (const item of Array.isArray(payload.results) ? payload.results : []) {
        const url = nonEmpty(item?.url);
        if (!url) continue;
        let index = sources.findIndex((s) => s.url === url);
        if (index < 0 && sources.length < 10) {
            index =
                sources.push({
                    url,
                    title: nonEmpty(item.title),
                    snippet: nonEmpty(item.snippet),
                }) - 1;
        }
        const ref = nonEmpty(item.ref_id);
        if (ref && index >= 0) refs.set(ref, index + 1);
    }
    // Only rewrite provider markers, never ordinary prose containing "cite".
    const labels = (ids: string) =>
        ids
            .split(/[,\s\uE000-\uE2FF]+/)
            .filter((id) => refs.has(id))
            .map((id) => `[${refs.get(id)}]`)
            .join(" ");
    const output = nonEmpty(payload.output)
        ?.replace(/\uE200cite\uE202([^\uE201\r\n]+)\uE201/g, (_, ids: string) =>
            ids.includes("†") ? `[${ids.slice(ids.indexOf("†") + 1).trim()}]` : labels(ids),
        )
        .replace(/\[(turn\d+\w+(?:,\s*turn\d+\w+)*)\]/g, (_, ids: string) => labels(ids));
    if (!output && !sources.length) return "No web search results returned.";
    return [
        ...(output ? [output, ""] : []),
        sources.length ? "Sources:" : "Sources: none returned by provider",
        ...sources.map(
            ({ title, url, snippet }, i) =>
                `${i + 1}. ${[title !== url && title, url, snippet && !output?.includes(snippet) && snippet].filter(Boolean).join("\n   ")}`,
        ),
    ].join("\n");
}

export default function web(pi: ExtensionAPI, request = globalThis.fetch) {
    const start = () => ({
        id: `search_session_${randomUUID().slice(0, 8)}`,
        owner: new WebOutput(),
    });
    let session = start();
    pi.on("session_start", () => {
        session = start();
    });
    pi.on("session_shutdown", () => session.owner.cleanup());
    pi.registerTool({
        name: "web_search",
        label: "Web Search",
        parameters,
        description:
            "Search the live web through Codex standalone search. Returns ranked sources and snippets without a separate model inference call. Limited to 50KB and 2000 lines.",
        promptSnippet: "Search the web using a natural-language query.",
        promptGuidelines: [
            "Use web_search for current, external, or recently changed information. Cite the returned source URLs in the final answer.",
            "web_search always uses Pi's openai-codex login. If authentication fails, use /login openai-codex.",
        ],
        async execute(_call, { query }, signal, update, ctx) {
            const { id, owner } = session;
            const body = JSON.stringify({
                id,
                model: "gpt-4o",
                commands: { search_query: [{ q: query }] },
            });
            update?.({
                content: [{ type: "text", text: "Searching the web…" }],
                details: undefined,
            });
            try {
                signal?.throwIfAborted();
                const response = await request(endpoint, {
                    method: "POST",
                    headers: await searchHeaders(ctx),
                    body,
                    signal,
                });
                if (!response.ok) {
                    void response.body?.cancel().catch(() => {});
                    if ([401, 403].includes(response.status))
                        throw new Error(
                            "Codex authentication was rejected. Use /login in Pi to re-authenticate Codex legacy (openai-codex).",
                        );
                    if (response.status === 429)
                        throw new Error("Codex web search is rate limited; retry later.");
                    throw new Error(`Codex web search returned HTTP ${response.status}.`);
                }
                const payload = await response.json();
                if (!Array.isArray(payload?.results) && typeof payload?.output !== "string")
                    throw new Error("Unexpected Codex search response format.");
                signal?.throwIfAborted();
                const { text, ...details } = await owner.retain(formatResults(payload));
                signal?.throwIfAborted();
                return { content: [{ type: "text", text }], details };
            } catch (error) {
                const message = signal?.aborted
                    ? "Search cancelled."
                    : error instanceof Error
                      ? error.message
                      : String(error);
                throw new Error(`web_search failed: ${message}`, { cause: error });
            }
        },
    });
}
