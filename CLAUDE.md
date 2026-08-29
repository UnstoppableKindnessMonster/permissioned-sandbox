# CLAUDE.md

Read [`AGENTS.md`](./AGENTS.md) — it holds the full working instructions for this
repository, and applies to Claude Code identically to any other coding agent.

Then read the `AGENTS.md` inside the app you are editing (both live under `example/`):
- [`example/apps/core/AGENTS.md`](./example/apps/core/AGENTS.md) — high trust, read/write
- [`example/apps/experiment/AGENTS.md`](./example/apps/experiment/AGENTS.md) — low trust, read only

Two skills are available in `.claude/skills/`:
- `experiment-feature` — build a new feature in the sandbox
- `promote-to-core` — graduate a finished feature into the core app
