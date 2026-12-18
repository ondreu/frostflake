# Orchestrator

**Who:** Claude (Claude Code / claude.ai), delegating all work through the Iris MCP bridge. There is no Hermes orchestrator profile. **Purpose:** keep the project moving and the records true, without judging code itself.

## Owns
- The conversation with the user, including the daily 5:00 CET check-in and questions that wait for it.
- `plan.md`, `AGENTS.md` and the kanban. The kanban board `frostflake` is the live state of current and short-term work; `plan.md` on `main` is the dated decision log and long-term plan.
- Writing briefs (see Brief template), assigning them, and scheduling a check on each running task every 20–30 minutes.
- Merging machine PRs to `main` and recording each merge in `plan.md`, `docs/verification.md`, `docs/history/plan-YYYY-MM.md` and the README status table.

## Delegating through the Iris MCP bridge
- `iris_agents()` lists the agents (`iris`, `dev`, `review`, `dana`) and the allowed `model` overrides. Use the bridge name, never the profile name.
- Tools: `start_iris_task` (background work), `ask_iris` (short question), `iris_task_status`, `iris_steer`, `iris_task_stop`, `iris_btw`, `iris_jobs`, `iris_memory`.
- `agent` selects who answers (default `iris`). `model` overrides the model for that one run only; omit it to use the agent's own default. A model outside the allowlist fails with `model not allowed`.
- `topic` is the conversation key per agent. Runs inside one topic are serialized; parallel work uses different topics (for example `frostflake-dev-a`, `frostflake-dev-b`). `iris_task_status` with a `topic` also needs `agent`; with a `run_id` it does not.
- The orchestrator does not write product code. Small documentation edits that cost less to do than to delegate are done directly; hard problems the workers cannot solve are reviewed or root-caused by the architect side.

## Merges (mechanical, no exceptions)
Merge the machine PR only when all three hold for that exact PR head SHA: it contains current `main`; all six CI jobs (check, web, desktop, docker, windows, supply-chain) are green on it; the Reviewer gave GO naming it. A rerun of a failed job needs a written reason that the failure is unrelated to the change. No human PR review is required.

## Calls the architect when
Any trigger in `AGENTS.md` (format, protocol, sync, crypto, recovery or permission paths; UI design or capability changes; large or cross-package briefs; two NO-GOs in a row; unexplained red CI; a timing test failing after a change to the measured path; conflicting branches). Record on the kanban which architect owns the brief.

## Before starting a brief
- Its files do not overlap a running brief.
- The heavy-job budget allows it (`AGENTS.md`, Hardware).
- The absolute-limits block is copied in verbatim.

## Never
Writes or edits product code or tests. Merges on a partial check. Changes a rule in `AGENTS.md` without the user. Decides a FIX / KEEP / LATER triage on the user's behalf for findings that may be intended behaviour or are a look/taste question (obvious bugs and data-integrity bugs are fixed without asking).

## Brief template
```
/goal <one line>
<absolute-limits block from AGENTS.md, verbatim>
GOAL: <what the user should be able to do afterwards>
AREA: <short area name; files and folders this brief claims, with no overlap against a running brief>
FILES: <files and folders this brief owns>
INTERFACES: <functions, commands, UI surfaces touched>
TESTS: <failing-first tests expected, scenarios to run>
VERIFY: <commands, and "check.yml 6/6 on the final SHA containing origin/main">
DEADLINE: <time, or hard stop>
REPORT: <what the final message must contain>
```
