# Collection description setting — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let the owner tell agents what the collection is and when to use the tool, without putting
collection-specific text in the repo.

**Why:** Claude Desktop's review of the tool description: the operating guidance is good, but the description never
says what the stories are or when to use them, so an agent may not connect a matching question to this tool.

**Approach (approved by the owner, 2026-12-06):** a new optional setting, `TOOL_COLLECTION_DESCRIPTION`.
- When set, its text starts the tool description, followed by the existing generic guidance.
- When unset or empty, the description is unchanged.
- **Rejected:** hard-coding the sentence (breaks CLAUDE.md's "keep it generic" and publishes personal details in
  a public repo), and having the API describe its own collection (it would need a change in the API repo, which is
  off-limits from here).

**Spec:** `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md` (sections "Settings", "The tool",
"Logging"). This plan amends them.

## Global Constraints

- **No new packages.**
- **The text is never logged.** It's free text; `server_start` keeps its current fields.
- **Validation:**
  - Trim leading and trailing whitespace; unset or blank means `null`.
  - At most 1000 characters after trimming. Otherwise `ConfigError` with `variable === "TOOL_COLLECTION_DESCRIPTION"`,
    and a message that doesn't contain the value.
- **Generic repo:** code, tests and README use neutral examples. The one exception, approved by the owner on
  2026-12-06, is `.env.example`, which carries the owner's sample sentence as a commented-out example.
- **README:** also gets a troubleshooting row. In Claude Desktop's log, "Dynamic Client Registration rejected (HTTP
  404)" means the token doesn't match; usually a missing `Bearer ` prefix in `AUTH_HEADER`.

## Review Focus

1. **Multi-line or padded text in `.env`.** It's trimmed, and the description stays one block, with no leading
   blank. Pinned in Task 1 (`trims the collection description`).
2. **A description that ends without a period.** The guidance still starts as a new sentence. Pinned in Task 1
   (`separates the collection description`).
3. **The text leaking into logs**, via `server_start` or request logs. Pinned in Task 1 (`collection description
   is never logged`).

---

### Task 1: Setting, description and docs

**Files:**
- Modify: `src/config.ts`, `src/searchTool.ts`, `src/mcpServer.ts`, `src/main.ts`, `.env.example`, `README.md`,
  spec (Settings table, The tool)
- Test: `test/config.test.ts`, `test/searchTool.test.ts`, `test/httpServer.test.ts`

**Interfaces:**
- `Config` gains `collectionDescription: string | null`.
- `describeTool(snapshot: HealthSnapshot, collectionDescription?: string | null): string`.
- `SearchToolDeps` gains `collectionDescription?: string | null`. `createMcpServer` passes it to `describeTool`, and
  `main.ts` sets it from `config.collectionDescription`.

**Steps:**

- [ ] **Step 1: Write the failing tests.**
  - **`test/config.test.ts`:**
    - `defaults` now expects `collectionDescription: null`.
    - `trims the collection description`: `"  These are sample notes.\n"` gives `"These are sample notes."`;
      `"   "` gives `null`.
    - `limits the collection description`: 1000 characters is accepted. 1001 characters throws `ConfigError` with
      `variable "TOOL_COLLECTION_DESCRIPTION"`, and its message doesn't contain the text.
  - **`test/searchTool.test.ts`:**
    - `starts with the collection description`: `describeTool(fixture, "These are sample notes. Use for team
      questions.")` starts with that text, and still contains `free of rate limits`.
    - `separates the collection description`: with `"These are sample notes"` (no period), the result starts with
      `"These are sample notes. "`.
    - `no collection description leaves the text unchanged`: `describeTool(fixture, null)` equals
      `describeTool(fixture)`.
  - **`test/httpServer.test.ts`:**
    - `tools/list shows the collection description`: with deps `collectionDescription: "These are sample notes."`,
      the tool's description starts with it.
    - `collection description is never logged`: run tools/list and tools/call with that deps value. No log line
      contains `"sample notes"`.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail (`collectionDescription` missing or ignored).
- [ ] **Step 3: Implement.**
  - **`describeTool`:** if the text is set, it goes first. Add `.` when it doesn't end in `.`, `!` or `?`, then a
    space, then the existing sentences.
  - **`.env.example`:** add a commented section. Explain the setting, give the 1000-character limit, and say the
    text goes to the agents that use the tool. Then an empty `TOOL_COLLECTION_DESCRIPTION=` line, and the owner's
    sample sentence as a commented-out example.
  - **README:** add a Settings row and a short "Describe your collection" note in the tool section, with a neutral
    example; also the troubleshooting row.
  - **Spec:** add the Settings row; the tool section notes the optional leading sentence.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: optional collection description at the start of the tool description`.
- [ ] **Step 6: Manual check.**
  - Restart the server with the setting in `.env`. The owner does this, since `.env` is theirs.
  - `tools/list` via `claude -p` shows the description starting with the owner's text. Report only "starts with
    the configured text: yes or no".
