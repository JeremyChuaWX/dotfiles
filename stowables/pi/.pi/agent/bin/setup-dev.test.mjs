import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// No host installs or network access. Model the updater switching fnm default before deleting v1.
test("development links follow a default Node upgrade but respect a non-default selection", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi setup-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const fnm = join(dir, "Application Support", "fnm");
    const alias = join(fnm, "aliases", "default");
    const sdk = "@earendil-works/pi-coding-agent";
    const local = join(dir, "node_modules", sdk);
    mkdirSync(join(fnm, "aliases"), { recursive: true });
    writeFileSync(join(dir, "package.json"), '{"private":true}');
    writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3,"packages":{"":{}}}');
    function install(version) {
        const prefix = join(fnm, "node-versions", version, "installation");
        const root = join(prefix, "lib/node_modules");
        const pi = join(root, sdk);
        for (const pkg of [
            "",
            "typebox",
            "@earendil-works/pi-agent-core",
            "@earendil-works/pi-ai",
            "@earendil-works/pi-tui",
        ]) {
            const path = pkg ? join(pi, "node_modules", pkg) : pi;
            mkdirSync(path, { recursive: true });
            writeFileSync(join(path, "package.json"), '{"main":"index.js"}');
            writeFileSync(join(path, "index.js"), "");
        }
        return { prefix, root, pi };
    }
    const setup = (prefix) =>
        execFileSync("sh", [fileURLToPath(new URL("setup-dev.sh", import.meta.url))], {
            cwd: dir,
            env: {
                PATH: process.env.PATH,
                HOME: dir,
                npm_config_prefix: prefix,
                npm_config_offline: "true",
            },
        });
    const a = install("v1"),
        b = install("v2");
    symlinkSync(a.prefix, alias);
    setup(a.prefix);
    assert.equal(realpathSync(local), realpathSync(a.pi));
    rmSync(alias);
    symlinkSync(b.prefix, alias);
    rmSync(a.prefix, { recursive: true });
    assert.equal(realpathSync(local), realpathSync(b.pi));
    assert.equal(
        realpathSync(join(dir, "node_modules/typebox")),
        realpathSync(join(b.pi, "node_modules/typebox")),
    );
    const custom = install("selected");
    setup(custom.prefix);
    assert.equal(realpathSync(local), realpathSync(custom.pi));
});
