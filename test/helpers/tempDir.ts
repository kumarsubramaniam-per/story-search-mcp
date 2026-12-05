import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/** Restores owner permissions on every entry so the directory can be removed after a test made it read-only. */
async function restorePermissions(path: string): Promise<void> {
  await chmod(path, 0o700).catch(() => {});
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await restorePermissions(child);
    else await chmod(child, 0o600).catch(() => {});
  }
}

/** A fresh directory under the OS temp folder, removed when the current test finishes. */
export async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "story-search-mcp-test-"));
  onTestFinished(async () => {
    await restorePermissions(dir);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

export const runningAsRoot = process.getuid?.() === 0;
