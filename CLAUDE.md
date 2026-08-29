# CLAUDE.md

Read [`AGENTS.md`](./AGENTS.md) — it holds the full working instructions for this
repository, and applies to Claude Code identically to any other coding agent.

Then read the `AGENTS.md` inside the app you are editing:
- [`apps/core/AGENTS.md`](./apps/core/AGENTS.md) — high trust, read/write
- [`apps/experiment/AGENTS.md`](./apps/experiment/AGENTS.md) — low trust, read only

Two skills are available in `.claude/skills/`:
- `experiment-feature` — build a new feature in the sandbox
- `promote-to-core` — graduate a finished feature into the core app
