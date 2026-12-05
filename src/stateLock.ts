/** One server process per state directory, so two processes can't share (and double) one daily count. */
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const LOCK_FILE = "server.lock";

/** Another live process holds the state lock. */
export class StateLockError extends Error {
  readonly pid: number;

  constructor(stateDir: string, pid: number) {
    super(`another server (process ${pid}) is already using the state directory ${stateDir}; run only one instance`);
    this.name = "StateLockError";
    this.pid = pid;
  }
}

export interface StateLock {
  release(): Promise<void>;
}

export interface LockOptions {
  /** Default process.pid. */
  pid?: number;
  /** Default: process.kill(pid, 0) succeeds or fails with EPERM. */
  isAlive?: (pid: number) => boolean;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readHolder(lockPath: string): Promise<number | null> {
  const text = await readFile(lockPath, "utf8").catch(() => "");
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

async function createExclusive(lockPath: string, pid: number): Promise<boolean> {
  try {
    await writeFile(lockPath, String(pid), { flag: "wx" });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

/** Creates stateDir if needed, then takes the lock. Rejects with StateLockError if a live process holds it. */
export async function acquireStateLock(stateDir: string, opts: LockOptions = {}): Promise<StateLock> {
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? processIsAlive;
  const lockPath = join(stateDir, LOCK_FILE);

  await mkdir(stateDir, { recursive: true });

  if (!(await createExclusive(lockPath, pid))) {
    const holder = await readHolder(lockPath);
    if (holder !== null && holder !== pid && isAlive(holder)) throw new StateLockError(stateDir, holder);
    // Stale: left by a dead process, unparseable, or our own pid reused after a restart.
    await unlink(lockPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
    });
    if (!(await createExclusive(lockPath, pid))) {
      // Another process won the race between our delete and our create.
      throw new StateLockError(stateDir, (await readHolder(lockPath)) ?? -1);
    }
  }

  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      await unlink(lockPath).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      });
    },
  };
}
