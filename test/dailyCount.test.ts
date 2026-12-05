import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DAILY_COUNT_FILE, loadDailyCount, saveDailyCount, utcDate } from "../src/dailyCount.js";
import { makeTempDir, runningAsRoot } from "./helpers/tempDir.js";

describe("utcDate", () => {
  it("formats the UTC calendar day", () => {
    expect(utcDate(Date.UTC(2026, 11, 5, 23, 59, 59))).toBe("2026-12-05");
    expect(utcDate(Date.UTC(2026, 11, 6, 0, 0, 0))).toBe("2026-12-06");
  });
});

describe("daily count file", () => {
  it("round trip", async () => {
    const dir = await makeTempDir();
    await saveDailyCount(dir, { date: "2026-12-05", count: 7 });
    await expect(loadDailyCount(dir)).resolves.toEqual({ kind: "ok", value: { date: "2026-12-05", count: 7 } });
    expect(await readFile(join(dir, DAILY_COUNT_FILE), "utf8")).toBe(
      JSON.stringify({ date: "2026-12-05", count: 7 }),
    );
    expect(await readdir(dir)).toEqual([DAILY_COUNT_FILE]);
  });

  it("missing file", async () => {
    const dir = await makeTempDir();
    await expect(loadDailyCount(dir)).resolves.toEqual({ kind: "missing" });
  });

  it("malformed files are unreadable", async () => {
    const contents = [
      "not json",
      "",
      "[]",
      '{"date":"2026-12-05"}',
      '{"count":1}',
      '{"date":"2026-12-05","count":-1}',
      '{"date":"2026-12-05","count":1.5}',
      '{"date":"2026-12-05","count":"3"}',
      '{"date":"05-12-2026","count":1}',
    ];
    for (const content of contents) {
      const dir = await makeTempDir();
      await writeFile(join(dir, DAILY_COUNT_FILE), content);
      expect(await loadDailyCount(dir), content).toEqual({ kind: "unreadable" });
    }
  });

  it.skipIf(runningAsRoot)("unreadable file", async () => {
    const dir = await makeTempDir();
    await saveDailyCount(dir, { date: "2026-12-05", count: 1 });
    await chmod(join(dir, DAILY_COUNT_FILE), 0o000);
    await expect(loadDailyCount(dir)).resolves.toEqual({ kind: "unreadable" });
  });

  it.skipIf(runningAsRoot)("save fails loudly", async () => {
    const dir = await makeTempDir();
    await chmod(dir, 0o500);
    await expect(saveDailyCount(dir, { date: "2026-12-05", count: 1 })).rejects.toThrow();
  });
});
