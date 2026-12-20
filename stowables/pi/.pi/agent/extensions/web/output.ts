import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    DEFAULT_MAX_BYTES,
    DEFAULT_MAX_LINES,
    formatSize,
    truncateHead,
} from "@earendil-works/pi-coding-agent";

const MiB = 1024 * 1024;

/** One owner per session. Late searches cannot save into the next session. */
export class WebOutput {
    private readonly directories = new Set<string>();
    private readonly pending = new Set<Promise<unknown>>();
    private bytes = 0;
    private closed = false;

    async retain(text: string) {
        const { truncated, totalBytes, totalLines } = truncateHead(text);
        if (!truncated) return { text, truncated };

        let fullOutputPath: string | undefined;
        let reason = "temporary storage failed";
        if (this.closed) reason = "session closed";
        else if (totalBytes > 10 * MiB) reason = "exceeds 10 MiB per-result quota";
        else if (this.bytes + totalBytes > 50 * MiB) reason = "exceeds 50 MiB session quota";
        else {
            // Reserve before yielding so simultaneous searches share the same limit.
            this.bytes += totalBytes;
            const write = this.save(text);
            this.pending.add(write);
            try {
                fullOutputPath = await write;
            } catch {
                this.bytes -= totalBytes;
            } finally {
                this.pending.delete(write);
            }
            if (this.closed) {
                reason = "session closed";
                fullOutputPath = undefined;
            }
        }
        const detail = fullOutputPath
            ? `Complete output retained at: ${JSON.stringify(fullOutputPath)}`
            : `Complete output was not retained: ${reason}`;
        const notice = `\n\n[Output truncated (${formatSize(totalBytes)}, ${totalLines} lines). ${detail}.]`;
        const preview = truncateHead(text, {
            maxBytes: DEFAULT_MAX_BYTES - Buffer.byteLength(notice),
            maxLines: DEFAULT_MAX_LINES - 2,
        });
        return { text: preview.content + notice, truncated, fullOutputPath };
    }

    private async save(text: string) {
        const dir = await mkdtemp(join(tmpdir(), "pi-web-")); // private (0700)
        this.directories.add(dir);
        const path = join(dir, "result.md");
        try {
            await writeFile(path, text, { mode: 0o600, flag: "wx" });
            return path;
        } catch (error) {
            await this.remove(dir);
            throw error;
        }
    }

    private async remove(dir: string) {
        try {
            await rm(dir, { recursive: true, force: true, maxRetries: 3 });
            this.directories.delete(dir);
        } catch {
            /* Best effort; keep the directory for a subsequent cleanup. */
        }
    }

    async cleanup() {
        this.closed = true;
        await Promise.allSettled(this.pending);
        await Promise.all(Array.from(this.directories, (dir) => this.remove(dir)));
    }
}
