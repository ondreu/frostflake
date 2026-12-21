# Working on Frostflake

This file is the standing rulebook for every agent on the project. `plan.md` is the dated decision log and long-term plan; the kanban board `frostflake` is the live state of current and short-term work. Dated history lives under `docs/history/`. When this file and a brief disagree, this file wins; when this file and the user disagree, the user wins.

## Absolute limits (every role, every brief)

Copy this block, unchanged, to the top of every brief.

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

## Speed mode (temporary, user, December 19, 2026; widened December 21)

Through January 4, 2027, or until the user ends it or the trial on a real vault starts, whichever comes first, these replace the matching rules below. The absolute limits above are unchanged. The Orchestrator reminds the user when it runs out.

- **Who codes.** The Architect (Claude Code on the build desktop) may write and push fixes directly, in files no running brief owns, through `scripts/run_heavy.sh` like any worker.
- **Merging.** A PR merges on six green jobs on its exact head, no conflict with `main`, and the Orchestrator's own reading of the diff. It need not contain current `main`, and a move of `main` needs no new gate. After every merge, look at the `main` CI run; a red `main` is fixed before anything else merges.
- **Reviewer.** One review, only for data-safety paths: storage, writes, delete, Trash, move, Undo and restore, sync, mesh, merge, crypto, keys and secrets, content sent off the device, recovery, file formats and permissions. After a NO-GO, each blocking finding is fixed with a test that fails without the fix, and the PR then merges without a second review, unless the fix changes how data is saved, deleted or sent; that needs a confirm of the fix only.
- **One PR per feature.** Batch related fixes and phases into one PR; no stacks of dependent PRs.
- **Flaky checks.** A failure listed under "Known flakes" in `plan.md` may be rerun once without a root cause; a second failure is real. A check that keeps failing at random on unrelated PRs is fixed, or that single check is switched off with a line in `plan.md` naming it and who restores it. Never switch off a data-safety check or a whole job.
- **Deploy.** Up to once a day the Orchestrator deploys `main` to the user's web app without asking, when all six jobs are green on that commit, through the usual nightly build and deploy script with its SHA-256 check, and tells the user what is new. The user tries it on a test vault, not on real notes.
- **UI changes** are used in a browser as a first-time user would, on desktop and phone, with screenshots, before they are called done. The user checks the look; no Dana walkthroughs.
- Still required: every bug fix has a test that fails without it; `WEB_BROTLI_CAP` is never raised; no model identifiers; English only.

## Roles (swarm, from December 15, 2026; roster narrowed December 17)

Each role's duties, inputs, outputs and report format are in [`docs/roles/`](docs/roles/README.md); the table is the summary.

| Role | Who | Owns | Never |
| --- | --- | --- | --- |
| Orchestrator | Claude (Claude Code / claude.ai) delegating through the Iris MCP bridge; no Hermes orchestrator profile exists | Talking to the user; `plan.md`, `AGENTS.md`, the kanban; writing briefs from the architect's designs; merging machine PRs to `main` | Writes product code; merges without the six-job gate and Reviewer GO; changes these rules without the user |
| Architect | Claude Code (Haiku subagents allowed); Codex temporarily in the same role; no Hermes fallback | Designs, large briefs, root-cause analysis, conflict resolution between branches | Two architects owning the same brief at once |
| Dev | One Hermes agent `ff-dev-core` (core + UI; bridge `agent="dev"`); several instances = several bridge topics | One brief each, one branch each, `iris/…` or `dev/…` | Editing files another running brief owns; pushing to `main` |
| Reviewer | `ff-reviewer` (bridge `agent="review"`) | GO / NO-GO with evidence on a branch + SHA | Rewriting the work under review; asking for rework on a GO |
| Dana | `ff-tester` (bridge `agent="dana"`) | Non-technical walkthroughs and visual style checks, reports under `docs/testing/` | Changing product code |

**Authority.** The gate decides merges, not a role. The orchestrator may merge the machine PR to `main` only when (1) the PR head contains current `main`, (2) all six CI jobs are green on that exact PR head SHA, and (3) a Reviewer GO names that SHA. Anything a rule here forbids needs the user, whoever asks.

**When the orchestrator must call the architect** (not optional):
- a change to a data format, protocol, sync, mesh, crypto, recovery or permission path;
- a design change to the UI or a removal or restriction of an existing capability;
- a brief touching more than about 10 files or more than one crate/package boundary;
- two NO-GOs in a row on the same brief;
- a red CI job nobody can explain from its log, or a timing test failing after a change to the measured path;
- conflicting merges between running branches.

**Single source of truth.** The kanban board `frostflake` is the live state of current and short-term work; `plan.md` on `main` is the dated decision log and long-term plan. A durable decision exists once it is in `plan.md` (or this file) on `main`; kanban status does not wait for it. The orchestrator records merges and decisions in `plan.md` as they land.

**File ownership.** Every brief names its files. Record the card's file/area claim before dispatch. The orchestrator does not start a brief whose files overlap a running brief; if overlap is unavoidable, the second brief waits or the architect splits the work.

**User triage.** Only findings that may be intended behaviour or are a look/taste question (Dana VISUAL) go to the user for FIX / KEEP / LATER before a Dev brief starts. Obvious bugs — including data-integrity bugs — are fixed without asking: the orchestrator opens a Dev brief straight away and lists the finding in the status. The user's triage answer is recorded in `plan.md`.

**Every result** is a branch plus SHA, with a report: what changed, tests (RED before the fix, GREEN after), scenarios run, CI run id and six job results, cleanup done.

## Briefs

A brief opens with `/goal <one line>` for long tasks, then the absolute-limits block, then: goal, files, interfaces, tests, verification commands, deadline or hard stop, and the report expected. One goal per brief. Workers finish in one turn, never end a turn to wait for their own helpers, push after each fix, and report "done" only with six green jobs on the final SHA. When a worker stops at its tool limit, send "continue" in the same topic. Restate an ignored rule more firmly and plainly. Workers share model quotas (OpenCode Go): at the first rate-limit error, run fewer workers. Run as many workers as the NAS memory and the desktop load allow, within the heavy-job rules.

## Language and copy

Write all repository material in English: UI copy, notes, docs, examples, comments, commit messages, branch reports. New and changed UI strings use stable i18n keys with English defaults; translate other locales before release. The default RAG evaluation corpus and queries are English. Commits and code never contain model identifiers.

## Product rules

- Priorities, in order: data safety, security, longevity, everyday use.
- Platform priority: web, Android, Linux. Windows and macOS get no new work; the `windows` CI job stays a gate.
- The core is Rust. Desktop and MCP write through the shared core and cover the same scenario. Consider mobile and web for every architectural change.
- External vaults open and index read-only until the user confirms editing; after that they are edited in place in their own structure (user, December 10).
- No migrations or backward-compatibility code for formats and protocols until the user starts real use (user, December 8).
- Every bug fix gets a test that fails without it.
- Verify edits on a synthetic vault, including byte preservation outside the edited range and changes made externally. State which scenarios ran before calling a change complete.
- Linux recovery verification: launch both clients with `--allow-write` against the same synthetic vault with `PKM_TEST_RECOVERY_STATE` pointing at the same private directory on the vault's filesystem; review saved versions by recovery ID; acknowledge only inspected versions; keep the recovery files.
- Markdown tables: full-grid parity with the "Markdown spreadsheets" plugin experience; filter and sort are view-only (sort can be kept on request); one-time calculations only. Live formulas only in CSV sheets (`![[name.csv]]` attachments or `csv`/`tsv` fences).
- `WEB_BROTLI_CAP` (570,000) is never raised without the user. Lazy-module caps move only with a stated reason.
- Plainva (AGPL with CLA) is inspiration only: never copy its code or text. Knap (MIT): vendor fixtures only, with the license notice.

## Design

Follow `docs/design/WORKFLOW.md`: define the user experience first, then shape functions and interfaces to deliver it; existing UI and APIs are not the design authority. Keep the user's deliberately requested capabilities, including those a mock omits; get explicit approval before removing, restricting or repurposing one. The approved design kit governs visual and interaction design; update the UI spec when an approved design changes behaviour. Use shared semantic Glacier tokens, 8px gaps, both density modes; inspect desktop and phone screens in both themes before merging; track evidence in `docs/design/COVERAGE.md` and exercise a disposable Snowbox copy or focused fixture.

## Git and gates

- `main` is the only long-lived branch. Work branches are short-lived and deleted once merged or abandoned. No human PR review; the orchestrator opens a machine PR for the merge gate. The coding sessions cannot delete remote branches; the orchestrator's worker does.
- The gate: push the exact commit to a work branch, run `check.yml` on it (the workflow also runs on pull requests), and merge the machine PR only when all six jobs pass on that exact PR head SHA and it contains current `main`. Rebase or merge `main` before gating; gate again if `main` moved in a file that code, tests or CI use (docs-only moves under `docs/` and Markdown do not need a new gate).
- Windows-only code (`cfg(windows)`) needs a green `windows` job on its branch before merging.
- A rerun is acceptable only for a failure shown to be unrelated to the change (for example a known harness race with its own fix branch). A timing test that fails just over its bound after a change to the measured path is a real regression until shown otherwise (December 15: a "flake" rerun let a per-query vault walk onto `main`).
- When merging two branches that both changed a test harness, keep the side whose harness matches the merged UI (December 15: a merge silently took a stale UI branch's version-history steps).
- After each push to `main`, look at every CI job and fix or delegate a red one at once.
- Local gates (`scripts/check.sh`, `scripts/web_checks.sh`, plus `scripts/desktop_checks.sh` for UI or desktop changes, each ending in `exit 0` on the exact commit) remain a valid alternative.
- Commit messages end with the attribution lines the session's tool requires. Verify that the remote branch points at the pushed commit; report push failures.

## Records

- `plan.md`: dated decision log and long-term plan. Record durable decisions, merges and blockers as they land; live short-term state is the kanban board `frostflake`.
- `docs/verification.md`: one short latest-result line per check; the dated entry goes to `docs/history/plan-2026-12.md` (monthly file).
- README status table: each part of the app and its state; update it whenever a part changes state.
- `docs/handover/`: branch inventories and handover notes.

## Hardware

Machine-specific details (addresses, paths, disk IDs, lock files, protected services, helper scripts) are in the local operations file, `frostflake-ops.local.md`, which the orchestrator keeps next to the agents' configuration and never commits (`*.local.md` is ignored by git). Every brief that touches a machine points to it.

**Build desktop** (Bazzite, Ryzen 5, RX 6800) runs builds and checks; the laptop and the NAS do not.
- Every heavy job (cargo, npm build, Playwright, `check.sh`, `web_checks.sh`, `desktop_checks.sh`, Android) runs through `scripts/run_heavy.sh` (`--exclusive` for a browser or Android job, `--wait` to queue). It applies the two shared lock slots (two `flock` lock files; paths in the local operations file), the load check (1-minute load below 16), memory limits (`MemoryHigh=14G`, `MemoryMax=18G`, `MemorySwapMax=2G`; Node `--max-old-space-size=4096`), `CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, the disk floors and the disk-guard pause marker. If it refuses, wait with `--wait` or stop and report. If an idle process holds a slot, report it; never bypass the slots.
- Desktop window checks on the build desktop: `scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh scripts/desktop_checks.sh`.
- Disk: build output goes to Frostflake's own folder on the build desktop's data disk (new checkouts through the checkout helper), or on the home disk within its floor. Floors: 5 GB on the home disk, 30 GB on the data disk. The data disk also holds the user's files: never touch them. Delete a checkout's build output once its work is pushed. Checkout roots carry an empty `.trackerignore`.
- Operational decisions (where build output goes, which disk, how many tasks, deleting Frostflake's own build output and checkouts) are the agents' to make within the absolute limits (user, December 12).
- No system packages on the build desktop. A sleep inhibitor may be held while work needs it and must be released afterwards.

**NAS** holds Hermes and its state, not builds. Its disk guard (every 30 minutes) cleans only Frostflake files and caches below 20% or 10 GB free and writes a pause marker below 10% or 5 GB; heavy work waits while the marker exists. Check its log at each morning report. Builds on the NAS only through the NAS build wrapper, and only while the build desktop does not answer SSH; never Android or `desktop_checks.sh` there.

**Session containers.** Subagents in their own worktrees build with `CARGO_TARGET_DIR` outside the main `target`. Start long gates as tracked background jobs, not `nohup`.

## Secrets

- Secrets live only in 0600 files or the password manager, are passed by file, never by argument, and are never printed. Which secret lives where is in the local operations file.
- GitHub `/actions/secrets` is off limits.

## Schedule

Work continues around the clock; questions for the user wait for the daily 5:00 CET check-in unless they block data safety. The orchestrator schedules a check on every running task (every 20–30 minutes) instead of waiting for the user to report.

## Future

After the Blood language compiler is released and the app is stable, start an experimental migration branch to Blood (user, December 14). Not now.
