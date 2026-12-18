# Roles

Who does what in the Frostflake swarm. `AGENTS.md` holds the rules every role follows (absolute limits, gates, hardware); these files say what each role does, what it receives, what it hands on, and how it reports. When a role file and `AGENTS.md` disagree, `AGENTS.md` wins.

| Role | File | In one line |
| --- | --- | --- |
| Orchestrator | [orchestrator.md](orchestrator.md) | Talks to the user, keeps the kanban live and `plan.md` as decision log, writes briefs, merges on evidence |
| Architect | [architect.md](architect.md) | Designs, root causes, large briefs, merge conflicts (Claude Code / Codex) |
| Dev | [dev.md](dev.md) | One brief, one branch, failing-first tests, six green jobs |
| Reviewer | [reviewer.md](reviewer.md) | GO or NO-GO on one SHA, with evidence |
| Dana | [dana.md](dana.md) | A non-technical first-time user who reports what confuses or breaks, and checks the look and style |

## Roster and orchestration (from December 17, 2026)

Orchestrator and Architect are Claude. The workers are Hermes agents on the NAS, reached through the Iris MCP bridge (`iris.o-uhnavy.com`, v2.1.1). The profiles `ff-architect`, `ff-dev-ui` and `ff-orchestrator` were deleted; their exports are backed up on the NAS (`/opt/data/backups/profile-exports/`).

| Bridge `agent` | Hermes profile | Role |
| --- | --- | --- |
| `iris` (default) | default | Vault, mail, cron, web, kanban housekeeping |
| `dev` | `ff-dev-core` | Dev (core + UI) |
| `review` | `ff-reviewer` | Reviewer |
| `dana` | `ff-tester` | Dana |

The bridge name is not the profile name: sending `ff-dev-core` as `agent` fails with `unknown agent`. `iris_agents()` returns the live list and the allowed `model` overrides. Details: [orchestrator.md](orchestrator.md).

## The loop

1. The user and the orchestrator agree on the next work in the kanban board `frostflake`; durable decisions are recorded in `plan.md`.
2. The orchestrator writes a brief, or asks the architect for a design or a large brief (see the triggers in `AGENTS.md`).
3. A Dev takes the brief and returns a branch plus SHA with six green CI jobs.
4. The Reviewer returns GO or NO-GO on that SHA. NO-GO goes back to the same Dev with the evidence.
5. On GO with six green jobs on a PR head SHA containing `main`, the orchestrator merges the machine PR and records the result.
6. After a batch merges, Dana walks the app; obvious bugs become Dev briefs straight away, and the user triages only findings that may be intended behaviour or a look/taste question; FIX items become Dev briefs.

Every hand-off is a branch name plus a full SHA, never "the latest".
