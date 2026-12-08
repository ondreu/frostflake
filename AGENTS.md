# Working on Rust PKM

Write all repository material in English, including UI copy, notes, documentation, examples, code comments, commit messages, and PR titles, descriptions, and comments. The prototype ships with English copy. Iris will add i18n keys in a later pass. Route any additional UI language through i18n.

Use English for the default RAG evaluation corpus and queries. Keep language-specific evaluation suites separate when the product calls for them.

Keep `main` as the sole branch on the remote. Commit all project work and push the session's commits to `origin/main` before ending the session. Verify that the remote branch points to the pushed commit and report any push failure.

Track `plan.md` and `AGENTS.md` on `main`. Keep the status table in `README.md` (each part of the app and its progress) current whenever a part changes state. Before closing a session, commit plan updates and workflow decisions with the project work. Resume from the verified remote revision and the next actionable step in the plan.

When asked to continue, open `plan.md`, check the working tree, and take the first actionable item in **Next work**. Keep `plan.md` current in every work session as milestones are reached. Before ending the session, record what was completed and verified, any blockers, and the next actionable step.

Give the user and Iris equal weight in design decisions. Consult Iris on agent workflows, MCP, batch writes, RAG, and NAS verification. Use Iris MCP only for repository administration such as creation, settings, and permissions. Run routine Git operations, including commits and pushes, directly with the available Git tools. Give Iris the relevant context and use synthetic examples. Use the Iris topic `rust-pkm-product-plan` for planning.

Include the full current contents of `plan.md` and `AGENTS.md` in the first message to Iris in every work session, including when continuing an existing topic.

The design draft provides a starting point. See `plan.md` for current decisions and open questions. The core is written in Rust. Desktop and MCP cover the same scenario. Consider how architectural changes affect mobile and web.

Desktop and MCP both write through the shared core. Open and index external vaults read-only. Verify edits on a synthetic vault, including byte preservation outside the edited range and changes made externally. State which verification scenarios ran before marking a change complete.

For Linux recovery verification, launch both clients with `--allow-write` against the same synthetic vault and point `PKM_TEST_RECOVERY_STATE` to the same private directory on the vault's filesystem. This variable enables batching and recovery together. Use the recovery ID to review the saved versions. Acknowledge only the versions that were inspected and retain the recovery files.

Run native desktop builds and window tests with `scripts/desktop_checks.sh` (CI job `desktop`). A session container without WebKitGTK can usually install it with `apt-get install libwebkit2gtk-4.1-dev webkit2gtk-driver xvfb` and `cargo install tauri-driver --locked`; delegate the run to Iris only when that fails, and record which runs she performed. Iris runs builds and checks on the Bazzite desktop (user decision, December 7: the X13 is too weak and dropped off the network under a full check plus a desktop build), (Ryzen 5, Radeon RX 6800), which can run several heavy jobs at once, within limits: at most 2 heavy jobs at a time across all Iris tasks, each with CARGO_BUILD_JOBS=4 and RUST_TEST_THREADS=4, started only while the 1-minute load is below 16 (three parallel checks reached a load of 181 on December 7). Each heavy job holds one of two shared lock slots (`flock -n -E 75 /var/home/ondreu/.iris-heavy-{1,2}.lock`, retried every 30 s), so a third cannot start even when tasks check the load independently; a task stops or deletes only processes and files it created itself, never another task's job or checkout; checkout roots carry an empty `.trackerignore` so the desktop's file indexer skips build output. Pause builds when `/var/home` has under 5 GB free, and delete a checkout's build output once its work is pushed. Iris runs tasks with her own tools only. Do not ask her to make paid model calls (for example through OpenRouter) unless the user approves them.

After starting an Iris task, schedule a check on it (for example with a delayed reminder) instead of waiting for the user to report that she is done. Check in at most every 20–30 minutes (user decision, December 7); while an Iris task runs long, keep 2–3 Iris tasks running. Work continues around the clock while the user is away; questions for the user wait for the daily 5:00 CET check-in.

Run `scripts/check.sh` before pushing; CI runs it on every push to `main`. After each push, look at the GitHub CI result for every job (check, web, desktop, docker), not only the local check, and fix or delegate a red job right away (CI was red unnoticed from December 7 to 8). Add a test that fails without the fix for every bug fixed. Record each verification run's result in `docs/verification.md` (latest result per check) and in `plan.md` (dated history).

## Orchestration (user decision, December 7)

The coding session works mainly as orchestrator, architect, and decider, and spends its own tokens sparingly. It scopes work into detailed, self-contained tasks and delegates them: 2–3 Iris tasks at a time, with an occasional single Haiku subagent or the session itself for small work (user decisions, December 7, to save tokens: prefer Iris for delegated work). It keeps the project moving around the clock by reviewing results, deciding, recording, and pushing, and writes code itself only for small fixes or when delegating would cost more than doing. Every delegated task names its files, interfaces, tests, verification commands, and the report expected.

Subagents in their own worktrees build with `CARGO_TARGET_DIR=/home/user/rust-pkm/target-agents`, never the main `target`: Cargo reuses a workspace crate built from another checkout of the same path layout, so a shared directory can check a stale crate. Push only when the `check.sh` log of that exact commit ends with `exit 0`. A commit rebased only over commits that change Markdown files alone keeps the check of its pre-rebase commit; CI checks the pushed result. While waiting for a lock slot, poll sparingly (about every 10 minutes) so a long wait does not exhaust a task's tool calls.
