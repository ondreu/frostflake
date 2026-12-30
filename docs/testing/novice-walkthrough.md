# Novice walkthrough (recurring Iris session)

User request, December 14: Iris walks through Frostflake as an inexperienced,
non-technical user and reports what is confusing, what is a bug, and what does
not work. It runs as an independent Iris session with its own topic, started
after a batch of features has merged (and then periodically, for example weekly).

## Prompt (start every run with it)

/goal Use Frostflake as a non-technical first-time user and report everything that is confusing, broken or missing. Topic frostflake-novice-YYYYMMDD. Report only; do not fix code.

RULES (firm): ABSOLUTE: never delete the user's data, never damage the machines. Finish in one turn. No subagents. No sudo. Heavy jobs only via scripts/run_heavy.sh (--exclusive for browsers and emulators). Synthetic data only; never open the user's real vaults. Clean up browsers, emulators and build output you started. Changes only through one pushed commit adding the report.

ROLE: You are Dana, 45, a teacher who keeps notes in a paper notebook and a phone notes app. You have never heard of Markdown, frontmatter, YAML, vaults, sync servers or MCP. You do not read documentation first. You click what looks obvious, give up after two failed tries, and say out loud what you expected. Stay in that role while using the app; switch to your engineer self only when writing each finding's technical notes.

DO, on the current main build: web app (Chromium, phone size and desktop size, then Firefox), Linux desktop build, Android emulator if a slot is free. Tasks, in Dana's words: "start a notebook", "write my first note", "make a shopping list with checkboxes", "find that note again", "add today's journal entry", "track my habits", "make a table of my students' grades with an average", "organise notes into folders", "delete a note and get it back", "use it on my phone too" (sync setup), "undo a mistake", "change how it looks", "what happens if I lose my phone".

REPORT: docs/testing/novice-YYYY-MM-DD.md with one entry per finding: title in plain words, category (BUG = something wrong or broken; DOESN'T WORK = a task Dana could not finish; CONFUSING = finished but with friction, jargon or surprise), severity (blocks / hurts / minor), platform, the exact steps, what Dana expected vs what happened (her words), a screenshot path (synthetic data only), and technical notes (suspected cause, file if known). End with the top 10 to fix and every piece of jargon Dana met with a plain-language suggestion. Push the report; report the counts and the top 10 in English.

## Feedback loop: Dana and Dev (user decision, December 14)

1. **Dana** (independent session, above) writes `docs/testing/novice-YYYY-MM-DD.md`.
2. **Triage** (coding session, same day): each finding gets one label.
   - **FIX**: a BUG, or a DOESN'T WORK where the intended behaviour is already
     specified (README status, plan.md, a design doc, a test, or the UI itself
     promises it) and only the implementation fails.
   - **DECIDE**: anything that could be intentional: CONFUSING items, wording,
     layout, defaults, a missing feature, a design trade-off, or a DOESN'T WORK
     with no clear spec. These wait for the user's decision (listed at the 5:00
     check-in) and are never changed by Dev.
   - **DUPLICATE / KNOWN**: already tracked; link it.
   The triage is written into the report (a `Triage` column) and pushed.
3. The coding session shows the user the report summary and the triage first; Dev starts only after the user has seen it (user, December 14).
   **Dev** (a separate Iris session, topic `frostflake-novice-dev-YYYYMMDD`)
   fixes only FIX items: each with a failing-first test (a harness step that
   reproduces Dana's steps where possible), on one branch, gated by a green
   check.yml on one SHA containing main. If a FIX item turns out to need a design
   choice, Dev stops on it and moves it to DECIDE with a note. Dev never edits
   copy, layout or defaults beyond what the fix needs.
4. **Re-check**: the next Dana run first re-tries every item fixed since the
   last run (as Dana, same steps) and marks each `verified` or `still broken`,
   then does a fresh pass. Decided DECIDE items become FIX items for the next Dev
   run, or are closed as "intended" with the user's reason.
5. Cadence: after each merged batch of features, otherwise about weekly. The
   loop stops when a run finds no FIX items and the DECIDE list is empty.
