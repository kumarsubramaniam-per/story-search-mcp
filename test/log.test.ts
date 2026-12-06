import { describe, expect, it } from "vitest";
import { createLogger } from "../src/log.js";

describe("logger", () => {
  it("writes one JSON line per event", () => {
    const lines: string[] = [];
    const logger = createLogger(
      (line) => lines.push(line),
      () => new Date("2026-12-05T12:00:00Z"),
    );
    logger.log({ event: "rate_limited", limit: "per_day" });
    expect(lines).toEqual(['{"ts":"2026-12-05T12:00:00.000Z","event":"rate_limited","limit":"per_day"}\n']);
  });
});
