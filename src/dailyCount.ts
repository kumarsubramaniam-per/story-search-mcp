/** The persisted count of paid searches for one UTC day. The file holds a date and a number, nothing else. */
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface DailyCount {
  /** UTC calendar day, "YYYY-MM-DD". */
  date: string;
  count: number;
}

export const DAILY_COUNT_FILE = "daily-count.json";

export type LoadResult = { kind: "ok"; value: DailyCount } | { kind: "missing" } | { kind: "unreadable" };

/** The UTC calendar day of an epoch-milliseconds time, as "YYYY-MM-DD". */
export function utcDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function isDailyCount(value: unknown): value is DailyCount {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { date, count } = value as Record<string, unknown>;
  return (
    typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    typeof count === "number" &&
    Number.isInteger(count) &&
    count >= 0
  );
}

/** Reads the counter file. Only a missing file is "missing"; any other problem is "unreadable". */
export async function loadDailyCount(stateDir: string): Promise<LoadResult> {
  let text: string;
  try {
    text = await readFile(join(stateDir, DAILY_COUNT_FILE), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "unreadable" };
  }
  try {
    const value: unknown = JSON.parse(text);
    return isDailyCount(value) ? { kind: "ok", value: { date: value.date, count: value.count } } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

/** Writes the counter to a temp file, then renames it over the real file. Rejects on any fs error. */
export async function saveDailyCount(stateDir: string, value: DailyCount): Promise<void> {
  const file = join(stateDir, DAILY_COUNT_FILE);
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify({ date: value.date, count: value.count }));
  await rename(temp, file);
}
