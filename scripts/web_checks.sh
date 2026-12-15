#!/usr/bin/env bash
# The web app in a real browser (CI job `web`): the storage spike against
# native pkm-mcp, sync through a local sync server with a native client, and
# the welcome screen (vaults in the browser's storage).
# Needs wasm-bindgen (the version in Cargo.lock) and Playwright with Chromium.
#
#   scripts/web_checks.sh [--browser chromium|firefox|webkit]
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build --locked -p pkm-mcp -p pkm-sync-server -p pkm-sync-native
[[ -d apps/web/node_modules ]] || npm --prefix apps/web ci --no-audit --no-fund
npm --prefix apps/web run build
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_web.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_mermaid.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_workflows.wasm
node scripts/web_workflows_abi.mjs apps/web/public/pkm_workflows.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_template.wasm
node scripts/web_template_abi.mjs apps/web/public/pkm_template.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_hearth.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_attachments.wasm
node scripts/web_mermaid_abi.mjs apps/web/public/pkm_mermaid.wasm
node scripts/web_hearth_abi.mjs apps/web/public/pkm_hearth.wasm
node scripts/web_attachments_abi.mjs apps/web/public/pkm_attachments.wasm
node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_tasks.wasm
node scripts/web_mermaid_abi.mjs apps/web/public/pkm_mermaid.wasm
node scripts/web_tasks_abi.mjs apps/web/public/pkm_tasks.wasm
node scripts/web_core_abi.mjs apps/web/public/pkm_web.wasm
node --experimental-strip-types scripts/preview_parity.mjs apps/web/public/pkm_web.wasm
node scripts/web_spike.mjs target/debug/pkm-mcp "$@"
node scripts/web_safety_net.mjs "$@"
node scripts/web_safety_backup.mjs "$@"
node scripts/web_drafts.mjs "$@"
node scripts/web_drafts.mjs --store indexeddb "$@"
node scripts/web_drafts.mjs --store indexeddb --throttle --burst-only "$@"
node scripts/web_drafts.mjs --store indexeddb --enter-lines-only "$@"
node scripts/web_fresh_note.mjs "$@"
node scripts/web_sync.mjs target/debug "$@"
node scripts/web_sync.mjs target/debug --store indexeddb "$@"
node scripts/web_welcome.mjs "$@"
node scripts/web_mobile.mjs "$@"
node scripts/web_shell.mjs "$@"
node scripts/web_tags_search.mjs "$@"
node scripts/web_attachments.mjs "$@"
node scripts/web_embeds.mjs "$@"
node scripts/web_hearth.mjs "$@"
node scripts/web_hearth.mjs "$@" --store indexeddb
node scripts/web_fix_hearth_1214.mjs "$@"
node scripts/web_grid_parity.mjs "$@"
node scripts/web_headers.mjs
node scripts/web_server_keys.mjs
node scripts/web_server_setup.mjs target/debug "$@"
NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_mode.mjs target/debug
NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_rotation.mjs target/debug
NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_large.mjs target/debug --notes 2000
node scripts/web_offline.mjs "$@"
node scripts/web_conflict_resolver.mjs target/debug --store opfs
