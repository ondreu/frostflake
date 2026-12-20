# Notebooks wiped ~20 s after load on app.frostflake.dev (December 20, 2026)

Status: root cause found; build-side fix on `claude/storage-loss-1220`. **The
live host still needs its configuration fixed** (see Remaining action).

## Symptom

After "New notebook", opening notes fails with "A browser file is temporarily
unavailable" (detail `NotFoundError at host.readNote · 0m 22s`) in Firefox and
Chromium. After F5 the Welcome screen no longer lists the notebook. Earlier
occurrences came at random times, from immediately to tens of minutes.

## Root cause

1. The host serving https://app.frostflake.dev (NAS nginx behind the
   Cloudflare Tunnel) answers `/signed-out.html` with
   `Clear-Site-Data: "cache", "cookies", "storage"`. That header is meant only
   for the web-server-mode session origin (`deploy/web/Caddyfile`, the
   `{$SESSION_HOST}` block); the local-first origin must never send it.
   Verified with `curl -sI https://app.frostflake.dev/signed-out.html` on
   December 20.
2. `apps/web/vite.config.ts` (`offlineShell`, the `staticFile` filter) listed
   every built `.html` file in `sw-manifest.json`, including
   `signed-out.html` (present in the live manifest).
3. `apps/web/public/sw.js` `commit()` (`cache.addAll(data.urls…)`) fetches
   every manifest URL on install and on each update check that finds a new
   build version. When the `signed-out.html` response arrives, the browser
   clears the whole origin: `rust-pkm.vaults`, `rust-pkm.vaults-forgotten`,
   every `notes-<id>` OPFS directory, IndexedDB and caches. The open tab keeps
   stale handles, so the next read throws `NotFoundError` in `OpfsStore.read`.

Timing: the worker is registered at load and its precache downloads the whole
shell (wasm included), so `signed-out.html` completes about 20 s after load.
That is the 22 s in both browsers. "Random times" are update checks (on load
and on `online`) that find a newly deployed nightly and precache again.

No application code removed or unlisted the notebook: the instrumented run
logged no `removeEntry`, `removeItem` or `deleteDatabase` from the app, and
both the list and its tombstone key were gone. `forget()` always writes the
tombstone key, so an app-side unlisting would have left that key.

## Reproduction (synthetic data, fresh profile)

Headless Chromium against the live site, with a probe that logs responses and
polls storage once a second (`New notebook` → name `Synthetic` → Create):

```
[2.2]  REQUEST  https://app.frostflake.dev/signed-out.html sw=true
[3.5]  STATE    ls=183 opfs=2
[19.7] RESPONSE 200 https://app.frostflake.dev/signed-out.html csd="cache", "cookies", "storage"
[20.5] STATE    ls=4 opfs=0          (list null, OPFS root empty)
```

## Fix (repository)

- `apps/web/src/offline-shell.ts`: the build's manifest filter; never lists
  `signed-out.html`. `vite.config.ts` uses it.
- `apps/web/public/sw.js`: refuses to fetch `signed-out.html` even if a
  manifest lists it, which covers manifests from builds deployed before this fix.
- `apps/web/src/vaults.ts`: hardening. A list write keeps entries it cannot
  read and copies a damaged list to `rust-pkm.vaults-damaged` first, so only
  `forget()` (the user's Delete) unlists a notebook.
- `navigator.storage.persist()` is requested on create and open, and the
  state is shown in Settings → Safety. It protects against eviction only,
  not against `Clear-Site-Data`.

Tests: `apps/web/tests/offline-shell.test.ts`,
`apps/web/tests/service-worker.test.ts` (signed-out test),
`apps/web/tests/vaults.test.ts` (two new tests),
`apps/web/tests/persistence.test.ts`, and the browser test
`scripts/web_clear_site_data.mjs`. That test runs the real `sw.js` against a
host that sends the live header; its control step must see the wipe.

## Remaining action (host, outside the repository)

Remove `Clear-Site-Data` from every response of app.frostflake.dev (the NAS
nginx config that copied the Caddyfile's session-origin headers). Until then,
anything that requests `/signed-out.html` on that origin, such as a link, a
typed URL or an old worker, still wipes the browser's notebooks. After the change,
`curl -sI https://app.frostflake.dev/signed-out.html | grep -i clear-site-data`
must print nothing.
