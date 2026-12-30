# Working on Frostflake

The standing rules for every agent on the project. `plan.md` holds the decisions and the long-term plan, the open pull requests the work in progress, `docs/open-issues.md` what is known and not done, `docs/history/` the past. If a brief disagrees with this file, this file wins; if the user disagrees, the user wins.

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

Until January 4, 2027, or until the user ends it or the trial on a real vault starts, these replace the matching rules below. The absolute limits stay. The Orchestrator reminds the user when it runs out.

- **Who codes.** The Architect may write and push fixes directly, in files no running brief owns, through `scripts/run_heavy.sh`.
- **Merging.** All jobs green on the PR's exact head, no conflict with `main`, and the Orchestrator's own reading of the diff. It need not contain current `main`. After every merge look at the `main` run; a red `main` is fixed before anything else merges.
- **Reviewer.** One review, only for data-safety paths: storage, writes, delete, Trash, move, Undo and restore, sync, mesh, merge, crypto, keys and secrets, content sent off the device, recovery, file formats, permissions. After a NO-GO every blocker is fixed with a test that fails without the fix, then the PR merges without a second review, unless the fix changes how data is saved, deleted or sent: that needs a confirm of the fix only.
- **One PR per feature**, with related fixes and phases in it; no stacks.
- **Flaky checks.** A failure listed under "Known flakes" in `plan.md` may be rerun once; a second failure is real. The web and window checks do this themselves (`scripts/probes.sh`): the job goes on after a failure, runs a failed check once more at its end and names one that then passes as unsteady in the run's summary. An unsteady check gets a fix. Checks that guard the user's data are run with `strict` there and get no second try. A check that keeps failing at random on unrelated PRs is fixed, or that one check is switched off with a line in `plan.md` naming it and who restores it. Never a data-safety check or a whole job.
- **Deploy.** Up to once a day the Orchestrator deploys a green `main` to the user's web app without asking, through the nightly build and the deploy script with its SHA-256 check, and tells the user what is new. It is tried on a test vault, not on real notes.
- **UI changes** are used in a browser as a first-time user would, desktop and phone, with screenshots, before they are called done. The user checks the look; no Dana walkthroughs.
- Still required: a failing-first test for every bug fix, `WEB_BROTLI_CAP` never raised, no model identifiers, English only.

## Roles

Duties, inputs and report formats are in [`docs/roles/`](docs/roles/README.md).

| Role | Who | Owns | Never |
| --- | --- | --- | --- |
| Orchestrator | Claude, delegating through the Iris MCP bridge; no Hermes profile | Talking to the user, `plan.md`, this file, briefs from the architect's designs, merging machine PRs | Writes product code; merges without the gate and a Reviewer GO; changes these rules without the user |
| Architect | Claude Code (Haiku subagents allowed), Codex temporarily; no Hermes fallback | Designs, large briefs, root causes, conflicts between branches | Two architects on one brief |
| Dev | `ff-dev-core` (bridge `agent="dev"`); more instances = more topics | One brief and one branch each, `iris/…` or `dev/…` | Edits files another running brief owns; pushes to `main` |
| Reviewer | `ff-reviewer` (`agent="review"`) | GO / NO-GO with evidence on a branch and SHA | Rewrites the work under review; asks for rework on a GO |
| Dana | `ff-tester` (`agent="dana"`) | Walkthroughs as a non-technical user, visual checks | Changes product code |

- **The gate decides merges, not a role.** The Orchestrator merges the machine PR only when its head contains current `main`, all CI jobs are green on that exact SHA, and a Reviewer GO names that SHA. Anything a rule here forbids needs the user, whoever asks.
- **The Orchestrator must call the Architect** for: a change to a data format, protocol, sync, mesh, crypto, recovery or permission path; a design change to the UI, or removing or restricting a capability; a brief over about 10 files or more than one crate or package boundary; two NO-GOs in a row on one brief; a red job nobody can explain from its log, or a timing test failing after a change to the measured path; conflicting merges between running branches.
- **Decisions** exist once they are in `plan.md` or here, on `main`. The Orchestrator records them and merges as they land.
- **File ownership.** Every brief names its files, and the claim is recorded before dispatch. Briefs that overlap wait, or the Architect splits the work.
- **Triage.** Only findings that may be intended or are a matter of taste go to the user (FIX / KEEP / LATER), and the answer goes to `plan.md`. Obvious bugs, data-integrity bugs included, are fixed at once and listed in the status.
- **Every result** is a branch and SHA with a report: what changed, tests (red before the fix, green after), scenarios run, CI run id and its result, cleanup done.

## Briefs

`/goal <one line>` for long tasks, the absolute-limits block, then goal, files, interfaces, tests, verification commands, deadline or hard stop, and the report expected. One goal per brief.

Workers finish in one turn, never end it to wait for their own helpers, push after each fix, and report "done" only with all jobs green on the final SHA. When one stops at its tool limit, send "continue" in the same topic. Restate an ignored rule more plainly. Workers share model quotas: at the first rate-limit error run fewer. Otherwise run as many as the NAS memory and the desktop load allow within the heavy-job rules.

## Language and copy

All repository material is in English: UI copy, notes, docs, comments, commits, reports, the RAG corpus and its queries. UI strings use stable i18n keys with English defaults; other locales are translated before release. No model identifiers in commits or code.

## Product rules

- Priorities, in order: data safety, security, longevity, everyday use.
- Platforms, in order: web, Android, Linux. Windows and macOS get no new work; the `windows` job stays a gate.
- The core is Rust. Desktop and MCP write through it and cover the same scenario. Consider mobile and web for every architectural change.
- External vaults open and index read-only until the user confirms editing; then they are edited in place, in their own structure.
- No migrations or backward compatibility for formats and protocols until the user starts real use.
- Every bug fix gets a test that fails without it.
- Verify edits on a synthetic vault: the bytes outside the edited range, and changes made from outside. Say which scenarios ran before calling a change complete.
- Linux recovery: launch both clients with `--allow-write` on one synthetic vault, `PKM_TEST_RECOVERY_STATE` pointing at the same private directory on the vault's filesystem; review saved versions by recovery ID; acknowledge only what you inspected; keep the recovery files.
- Markdown tables: full parity with the "Markdown spreadsheets" plugin; filter and sort are view-only (a sort can be kept on request); one-time calculations only. Live formulas only in CSV (`![[name.csv]]` files or `csv`/`tsv` fences).
- `WEB_BROTLI_CAP` (570,000) is never raised without the user. Lazy-module caps move only with a stated reason.
- Plainva (AGPL with CLA) is inspiration only: never copy its code or text. Knap (MIT): vendor fixtures only, with the licence notice.

## Design

Follow `docs/design/WORKFLOW.md`: the user experience first, then the functions and interfaces that deliver it; existing UI and APIs are not the authority. Keep what the user asked for, also where a mock omits it; removing, restricting or repurposing it needs the user's word. The approved design kit governs looks and interaction; update the UI spec when an approved design changes behaviour. Shared semantic Glacier tokens, 8px gaps, both densities; desktop and phone in both themes before merging, on a disposable Snowbox copy or a focused fixture; evidence goes to `docs/design/COVERAGE.md`.

## Git and gates

- `main` is the only long-lived branch. Work branches are short-lived and deleted once merged or abandoned; coding sessions cannot delete remote ones, the Orchestrator's worker does. No human PR review.
- The gate: push the exact commit, let `check.yml` run on it, and merge the machine PR only when all jobs pass on that head and it contains current `main`. Gate again if `main` moved in a file that code, tests or CI use; Markdown and `docs/` moves need none.
- Windows-only code (`cfg(windows)`) needs a green `windows` job on its branch.
- Rerun only a failure shown to be unrelated. A timing test just over its bound after a change to the measured path is a real regression until shown otherwise.
- When two branches changed one test harness, keep the side that matches the merged UI.
- After each push to `main` look at every CI job; fix or delegate a red one at once.
- Local gates (`scripts/check.sh`, `scripts/web_checks.sh`, and `scripts/desktop_checks.sh` for UI or desktop changes, each ending in `exit 0` on the exact commit) are a valid alternative.
- Commit messages end with the attribution lines the session's tool requires. Check that the remote branch points at the pushed commit; report push failures.

## Records

- `plan.md`: decisions in force, open work, blockers, the long-term plan.
- `docs/verification.md`: one short latest-result line per check; the dated entry goes to the month's file in `docs/history/`.
- `README.md` is for people who use the app: what it does and the state of each platform. It is a short introduction, not a manual or a changelog: change it only for a new area of the app or a platform's state, in one line. Commands, details and limits go in `docs/`.
- `docs/open-issues.md`: what is known and not done. A fixed item is removed in the PR that fixes it.

## Hardware

Addresses, paths, disk IDs, lock files, protected services and helper scripts are in the local operations file, `frostflake-ops.local.md`, kept next to the agents' configuration and never committed (`*.local.md` is ignored). Every brief that touches a machine points to it.

**Build desktop** (Bazzite, Ryzen 5, RX 6800): runs builds and checks; the laptop and the NAS do not.
- Every heavy job (cargo, npm build, Playwright, the check scripts, Android) runs through `scripts/run_heavy.sh`: `--exclusive` for a browser or Android job, `--wait` to queue. It applies the two shared lock slots, the load check (1-minute load below 16), the memory limits (`MemoryHigh=14G`, `MemoryMax=18G`, `MemorySwapMax=2G`; Node `--max-old-space-size=4096`), `CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, the disk floors and the disk guard's pause marker. If it refuses, wait with `--wait` or stop and report. Report an idle process that holds a slot; never bypass the slots.
- Desktop window checks: `scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh scripts/desktop_checks.sh`.
- Build output goes to Frostflake's own folder on the data disk (new checkouts through the checkout helper), or on the home disk within its floor: 5 GB there, 30 GB on the data disk. The data disk also holds the user's files: never touch them. Delete a checkout's build output once its work is pushed. Checkout roots carry an empty `.trackerignore`.
- Where build output goes, how many tasks run, and deleting Frostflake's own output and checkouts is for the agents to decide, within the absolute limits.
- No system packages. A sleep inhibitor may be held while work needs it and is released afterwards.

**NAS**: holds Hermes and its state, not builds. Its disk guard (every 30 minutes) cleans only Frostflake files and caches below 20% or 10 GB free, and writes a pause marker below 10% or 5 GB; heavy work waits while the marker exists. Check its log at each morning report. Builds there only through the NAS build wrapper and only while the build desktop does not answer SSH; never Android or `desktop_checks.sh`.

**Session containers**: subagents in their own worktrees build with `CARGO_TARGET_DIR` outside the main `target`. Long gates are tracked background jobs, not `nohup`.

## Secrets

- Only in 0600 files or the password manager, passed by file, never by argument, never printed. Which lives where is in the local operations file.
- GitHub `/actions/secrets` is off limits.

## Schedule

Work continues around the clock; questions for the user wait for the daily 5:00 CET check-in unless they block data safety. The Orchestrator schedules a check on every running task every 20–30 minutes instead of waiting for the user to report.

## Future

After the Blood language compiler is released and the app is stable, start an experimental migration branch to Blood. Not now.
