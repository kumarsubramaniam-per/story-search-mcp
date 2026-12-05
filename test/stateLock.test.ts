import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireStateLock, LOCK_FILE, StateLockError } from "../src/stateLock.js";
import { makeTempDir } from "./helpers/tempDir.js";

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function lockError(promise: Promise<unknown>): Promise<StateLockError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(StateLockError);
    return err as StateLockError;
  }
  throw new Error("expected a StateLockError");
}

describe("acquireStateLock", () => {
  it("creates the directory and the lock", async () => {
    const dir = join(await makeTempDir(), "nested", "state");
    const lock = await acquireStateLock(dir, { pid: 4242 });
    expect(await readFile(join(dir, LOCK_FILE), "utf8")).toBe("4242");
    await lock.release();
    expect(await exists(join(dir, LOCK_FILE))).toBe(false);
  });

  it("refuses when a live process holds it", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, LOCK_FILE), "999");
    const err = await lockError(acquireStateLock(dir, { pid: 4242, isAlive: (p) => p === 999 }));
    expect(err.pid).toBe(999);
    expect(err.message).toContain("999");
    expect(err.message).toContain(dir);
    expect(await readFile(join(dir, LOCK_FILE), "utf8")).toBe("999");
  });

  it("replaces a stale lock", async () => {
    const cases: Array<[string, (pid: number) => boolean]> = [
      ["999", () => false],
      ["garbage", () => true],
      ["", () => true],
      ["4242", () => true],
    ];
    for (const [content, isAlive] of cases) {
      const dir = await makeTempDir();
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, LOCK_FILE), content);
      const lock = await acquireStateLock(dir, { pid: 4242, isAlive });
      expect(await readFile(join(dir, LOCK_FILE), "utf8"), `stale lock "${content}"`).toBe("4242");
      await lock.release();
    }
  });

  it("release is idempotent", async () => {
    const lock = await acquireStateLock(await makeTempDir(), { pid: 4242 });
    await lock.release();
    await expect(lock.release()).resolves.toBeUndefined();
  });

  it("two acquirers in one directory", async () => {
    const dir = await makeTempDir();
    const first = await acquireStateLock(dir, { pid: 1, isAlive: () => true });
    const err = await lockError(acquireStateLock(dir, { pid: 2, isAlive: () => true }));
    expect(err.pid).toBe(1);
    await first.release();
  });
});
