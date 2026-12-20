# web

Ported from [pui](https://github.com/JeremyChuaWX/pui) (`src/modules/web`) into a standalone pi extension.
Registers `web_search`.

`web_search` calls the ChatGPT Codex standalone `/backend-api/codex/alpha/search` endpoint.
It makes no separate model inference request. Results still count toward the parent model's context.

Authentication always uses Pi's **Codex** login (`openai-codex`), regardless of the active
model. Sign in with `/login openai-codex` in Pi. Credentials are resolved through Pi's model registry on every
search, including OAuth refresh; the extension does not read credential files directly.
There are no `CODEX_ACCESS_TOKEN` / `WEB_SEARCH_MODEL` overrides or Codex CLI credential fallback.

The tool call holds the query; the answer holds the sources, not a second metadata copy. The numbered list keeps URLs and omits snippets already present verbatim in the answer. HTTP failures report status or login/rate-limit advice without reading the error body.

Output is limited to 50 KB and pi's default line limit, with at most 10 sources. When a complete
formatted result exceeds that, the extension may retain it in a private temporary `result.md` and
include the path in the result. Retention is best-effort and capped at 10 MiB per result and 50 MiB
per session; retained files are removed at session shutdown.

`index.ts` handles search and source references. `output.ts` owns private files and quotas.
The extension does not register a crawler.
