import { readdirSync, readFileSync } from "node:fs";
import { parseFrontmatter, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { JobConfig } from "./protocol.ts";

type Profile = Pick<
    ToolDefinition,
    "name" | "label" | "description" | "promptSnippet" | "promptGuidelines"
> &
    Pick<JobConfig, "model" | "thinkingLevel" | "tools" | "promptMode"> & { blocking: boolean };

const dir = new URL("./profiles/", import.meta.url);
export const profiles = readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => {
        const { frontmatter, body } = parseFrontmatter<Profile>(
            readFileSync(new URL(encodeURIComponent(file), dir), "utf8"),
        );
        const { model, thinkingLevel, tools, promptMode, ...profile } = frontmatter;
        return {
            ...profile,
            config: {
                model,
                thinkingLevel,
                tools,
                promptMode,
                systemPrompt: body,
                inactivityMs: 10 * 60_000,
                hardMs: 60 * 60_000,
            },
        };
    });
