# CLAUDE.md — story-search-mcp
- Design first (superpowers: brainstorm → plan → TDD). Work one milestone at a time; stop and summarize.
- Ask before installing any package.
- Keep it generic: no dataset-specific words, titles, ids or text anywhere in the repo.
- Never log or store query or story text; log to stderr only. Never print `.env` or secrets.
- Every logic change ships with offline vitest tests (mock fetch). Fixing a bug means adding a test that fails without the fix.
- The story-search API's contract comes from its GitHub repo only (github.com/kumarsubramaniam-per/story-search, `main`; spec.md §6 and §11), read with `gh api` or the web, never from a local clone. Don't read, search or change any local clone of that repo from here: it holds `.env` secrets and logs, and its working tree may differ from what is published. When a design depends on the contract, note the commit it was read at.
