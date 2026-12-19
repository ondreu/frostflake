# Orchestrator handover: cloud session to local desktop session (December 19, 2026)

Why: the user moves the Orchestrator and Architect (Claude) from the cloud session to a local session on the build desktop, next to the repo, with the Hermes agents still reachable through the Iris MCP bridge. Goal: shorter loops. Fix and test locally first, use the CI gate only when merging, batch related fixes into one PR, keep subagents for review of data-safety paths, Dana walkthroughs and Codex briefs.

## Standing rules

AGENTS.md is the rulebook (absolute limits block at the top of every brief, six-job gate, Reviewer GO naming the exact SHA, no model identifiers in repo text, English only, `WEB_BROTLI_CAP` 570,000 never raised). Local gates (`scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`, each ending in `exit 0` on the exact commit, always through `scripts/run_heavy.sh`) are a valid alternative to CI for merging. Merge procedure used so far: rebase linearly onto current `main`, push with `--force-with-lease=<branch>:<old sha>`, wait for six green on the exact PR head, Reviewer GO naming the SHA, `gh api -X PUT repos/ondreu/frostflake/pulls/N/merge -f merge_method=rebase -f sha=<head>` (squash only when a branch carries merge commits, as with the Codex branch). GitHub requires strict up-to-date: every merge into `main` forces a rebase and a new run of the other open PRs. Never force-push a PR branch from `FETCH_HEAD`; use named refs and explicit SHAs.

## User decisions of December 19 (stabilization mode)

- Priority: a usable app. Reliability of the web build first, then folder operations in the Explorer (critical, core is merged), then basic Explorer and phone UI, then Android, then a trial on a disposable, backed-up vault. Slice 3 of `docs/design/conventional-ui.md` is judged by the Orchestrator: daily-use screens first (Explorer, Trash, Search, Settings), Hearth last.
- Deferred: Hearth card permissions (once per card), search while typing, the new-task form and its field settings, artifact appearance, the rest of Hearth.
- Sync as a device graph is a VIEW only (`docs/design/sync-mesh-graph.md`). If it needs any change to the sync or mesh protocol it is not done. Slice 1 (links from this device, fading with time) needs none; slice 2 (links between other devices) is cancelled unless the user asks.
- Person (and every other object type) is a base like any other: its view must filter by its type. Not yet checked in code.
- Codex gets big or complex tasks when the user hands them over (candidates: KL-MERGE, KL-ANDROID). The user decides the hand-over; the Orchestrator writes the brief.
- Model costs: Dev runs on the cheap default; the free models offered through the bridge are rejected by the provider (HTTP 400 "isn't included in OpenCode Go"); do not retry them; keep at most two or three parallel workers.
- The user gives feedback in short bullet lists after real use; fix obvious bugs without asking; questions only as FIX / KEEP / LATER with a recommendation.

## State of `main` and deployment

`main` = `d8e4cd8f` after PR #116 (web reliability: OPFS read conflicts are retried, the Explorer keeps its last good listing, safe error detail) on top of PR #112 (embers rise, static glow under reduced motion, "See raw text" removed). Live web build on app.frostflake.dev = `9a3cd952` (deployed December 19 with SHA-256 check by Iris through `frostflake-web-deploy.sh`; `nightly.yml` via `workflow_dispatch -f ref=main` builds the release, Iris deploys). Everything merged after `9a3cd952` is not live yet (PR #112, PR #116 and the docs PRs). Deploy after the next batch.

Merged December 19: #105 UI slice 2, #106/#111/#113 records and the Sync graph design, #107 folder operations in the core (squash), #108 menu width and phone Back, #109 New object probe hardening, #110 folder journal bound to the vault generation, #112 embers.

## Open work in flight

| Item | Branch / PR | State |
| --- | --- | --- |
| Menu, touch drag, Ctrl+Z after delete, duplicate Delete label, glued menu rows (Dana run 13 findings 3, 4, 11, 12) | `dev/run13-menu-drag-1219`, PR #114 | Dev run `run_633e898aebdf406aad45d3498e6f19de` running; head moves; needs rebase on `main`, six green, Reviewer GO |
| DONE in #116 (merged): web "A browser file is temporarily unavailable" and files vanishing after files -> objects -> files (user, web, very frequent) | `dev/web-unavailable-1219` (head `876858e8`) | Dev run `run_48329d5b70ee4840937dae8643e041ce` running ~3 h; root cause not yet reported; the sentence hides the real DOMException (`apps/web/src/note-open.ts`, `describeHostError`); commits add a safe error detail and a never-empty listing probe. HIGHEST PRIORITY; reproduce on a larger real vault locally |
| White screen up to 20 s at start, new notebook slow with no progress | `dev/web-startup-1219` (head `ef1e426c`) | Dev run `run_d3a2106024cd4ffc81b97a2343b55252` running; measures first; do not touch `storage.ts`, `browser-host.ts` in parallel with the previous row |

Rule for the Dev runs above: they hit an approval gate once (a `setsid` background measure script on the build desktop); the user approved. Hard stops in their briefs are December 19 21:00-22:00 UTC. When a run stops at its tool limit, send "continue" in the same topic.

## Findings backlog (all from the user or Dana run 12/13)

- Folder rename/move/copy/delete in the Explorer are disabled "Not available yet" (UI wiring of the merged core; `host.ts` folder methods are optional, `context-menu-model.ts` `hasFolderWrite:false`). Needs web, desktop and MCP behaviour parity and Undo.
- Run 13: Settings and Sync jargon (list in `docs/testing/novice-2026-12-19-run13.md` and run 12 section (g)); Bases have no Add row control (user: KEEP, New object is the way); the "Person" view does not filter; search reacts only to Enter; four similar date boxes in the new-task form; every Hearth card asks for its own permission.
- Tab Rename advertises F2 (handled on Explorer rows only); Close others / Close to the right skip the draft prompt (drafts are kept); OPFS `deleteStore` takes no Web Lock (fail-safe through the generation binding); no dedicated test for a generation-less journal; `describeHostError` can leak raw text for a plain `Error`; non-UTF-8 `.csv` rename decode edge; `docs/ui-spec.md:256` "Home" label; web-session close-copy gap (`apps/web/src/server-main.tsx` passes no vaultKey).
- Recurring CI flakes to harden rather than rerun forever: `desktop_welcome.mjs` ("no such element" at the join step, welcome-location timeout), `desktop_mesh_setup.mjs`, `desktop_safety_backup.mjs`, the shader-cache `ENOTEMPTY` on teardown.
- Still unverified on devices: touch drag, Android table/checklist, Android Back, desktop table average control.
- Missing guard: a large synthetic vault in CI with speed budgets (first paint, open note, file list at 5,000 notes).

## Reports and records

`docs/testing/novice-2026-12-18-run11.md`, `novice-2026-12-19-run12.md`, `novice-2026-12-19-run13.md` live on branches `iris/novice-run11`, `iris/novice-run12`, `iris/novice-run13` (not merged to `main`). `plan.md` has a record for every merge up to #110 (December 19, 13:00 UTC); PR #112 and this handover are not recorded there yet.

## Scheduled checks in the cloud session

The cloud session has three hourly triggers (`trig_01RUUFxSMwu66vewP6VAbR37` :07, `trig_01MCvcDHvfhQffnfMdHkgLmB` :27, `trig_01CXRs7YjoNHfeUzP6onCtEq` :47) and a morning check-in `trig_01B8G8v2V8zc39fKXmtPsq3K` (03:52 UTC, the 5:00 CET report). They are disabled when the local session takes over so nothing runs twice; recreate local checks there if the user wants them.

## Bridge notes

Iris MCP tools: `start_iris_task` (parameters `message`, `topic`, `agent`, optional `model`), `iris_task_status`, `iris_jobs`, `iris_steer`, `iris_agents`. Agents: `dev` (`ff-dev-core`), `review` (`ff-reviewer`, cannot run browsers, reads CI logs), `dana` (`ff-tester`, writes under `docs/testing/` on `iris/*` branches), `iris` (operations and web deploy). Parallel work uses different topics.
