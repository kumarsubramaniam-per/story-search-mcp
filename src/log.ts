/**
 * Structured logs: one JSON line per event on stderr (stdout is never used). Each event type allows only numbers,
 * fixed codes and settings, so query text, story text, API error messages and the token have nowhere to go.
 */
import type { Mode, View } from "./apiClient.js";

export type LogEvent =
  | { event: "server_start"; host: string; port: number; api_url: string; per_minute: number; per_day: number }
  | { event: "server_stop" }
  | {
      event: "search";
      mode: Mode | "unknown";
      k: number | null;
      view: View | null;
      query_chars: number;
      results: number | null;
      ms: number;
      /** "ok", an error kind, "api_error:<code>", or a local refusal code. */
      outcome: string;
    }
  | { event: "rate_limited"; limit: "per_minute" | "per_day" | "state_error" }
  | { event: "api_unreachable" }
  | { event: "version_mismatch"; api_version: number }
  | { event: "state_file_error" }
  | { event: "request_refused"; status: number; reason: "host" | "origin" | "token" | "method" | "not_found" };

export interface Logger {
  log(e: LogEvent): void;
}

export function createLogger(
  write: (line: string) => void = (line) => {
    process.stderr.write(line);
  },
  now: () => Date = () => new Date(),
): Logger {
  return {
    log(e) {
      write(`${JSON.stringify({ ts: now().toISOString(), ...e })}\n`);
    },
  };
}
