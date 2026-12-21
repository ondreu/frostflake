# Graph layout chunk fails to load — verification

Found by PR #152's `web-firefox` job (run 50851999240): `web_graph_panel_probe.mjs` recorded the page error `error loading dynamically imported module: …/graph-force-*.js`. `graph.tsx` started `import("./graph-force")` with no rejection handler, so a failed load (a navigation while it loads, as in that probe, a dropped connection, or a deploy that removed the old chunk) became an uncaught error and left the graph stage blank with no message.

Fix: the failure is handled; the graph says "The graph layout could not load." with *Try again*, which loads the chunk again.

## Probe (`scripts/web_graph_panel_probe.mjs`, check "layout chunk fails to load")

The chunk request is aborted: the notice appears and no page error is recorded; with the route restored, *Try again* removes the notice, it stays away, and the canvas is drawn.

- RED (`main` graph code): `FAIL chromium/desktop layout chunk fails to load: locator.waitFor: Timeout 20000ms exceeded.`
- GREEN: `web_graph_panel_probe.mjs` 8/8 (Chromium here; Firefox in CI).

## Screenshots

`graph-layout-load/before*.png` (blank stage) and `after*.png` (notice), light and dark. Phone uses the same component.
