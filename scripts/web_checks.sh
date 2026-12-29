#!/usr/bin/env bash
# The web app in a real browser (CI job `web`): the storage spike against
# native pkm-mcp, sync through a local sync server with a native client, and
# the welcome screen (vaults in the browser's storage).
# Needs wasm-bindgen (the version in Cargo.lock) and Playwright with Chromium.
#
#   scripts/web_checks.sh [--browser chromium|firefox|webkit]
#
# CI splits the stages over parallel jobs with --ci-part=build|spike|rest1|rest2|rest3.
# Every stage still runs, exactly once; without --ci-part the whole script runs
# in sequence (the local gate and the default CI invocation stay unchanged).
set -euo pipefail
cd "$(dirname "$0")/.."

part=all
args=()
for arg in "$@"; do
  case "$arg" in
    --ci-part=*) part="${arg#--ci-part=}" ;;
    *) args+=("$arg") ;;
  esac
done
if ((${#args[@]} > 0)); then set -- "${args[@]}"; else set --; fi

build() {
  cargo build --locked -p pkm-mcp -p pkm-sync-server -p pkm-sync-native
  cargo build --locked -p pkm-relay --example local_relay -p pkm-mesh-iroh --example pair_probe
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
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_import.wasm
  node scripts/web_import_abi.mjs apps/web/public/pkm_import.wasm
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_sheets.wasm
  node scripts/web_sheets_abi.mjs apps/web/public/pkm_sheets.wasm
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_tables.wasm
  node scripts/web_tables_abi.mjs apps/web/public/pkm_tables.wasm
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_tasks.wasm
  node scripts/web_mermaid_abi.mjs apps/web/public/pkm_mermaid.wasm
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_model.wasm
  node scripts/web_tasks_abi.mjs apps/web/public/pkm_tasks.wasm
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/src/generated/pkm_mesh_web_bg.wasm
  node scripts/web_core_abi.mjs apps/web/public/pkm_web.wasm
  node --experimental-strip-types scripts/preview_parity.mjs apps/web/public/pkm_web.wasm
  node scripts/web_sw_manifest_headers.mjs
  # The built-in agent's tools over the web host and the core just built.
  node --experimental-strip-types --test apps/web/tests/real-core/*.test.ts
}

spike() {
  node scripts/web_spike.mjs target/debug/pkm-mcp "$@"
  # Sync between devices, with a relay and a native device on this machine:
  # here because rest3 ran into the job's 30-minute limit with it (December 26).
  node scripts/web_mesh.mjs target/debug
  node scripts/web_mesh.mjs target/debug --only start,scan,ways,mailbox
  node scripts/web_mesh.mjs target/debug --only desktop,ways,mailbox --store indexeddb
}

rest1() {
  node scripts/web_safety_net.mjs "$@"
  node scripts/web_safety_backup.mjs "$@"
  node scripts/web_vault_export_probe.mjs "$@"
  node scripts/web_pdf_export_probe.mjs "$@"
  node scripts/web_drafts.mjs "$@"
  node scripts/web_drafts.mjs --store indexeddb "$@"
  node scripts/web_drafts.mjs --store indexeddb --throttle --burst-only "$@"
  node scripts/web_drafts.mjs --store indexeddb --enter-lines-only "$@"
  node scripts/web_close_flush.mjs "$@"
  node scripts/web_close_flush.mjs --store indexeddb "$@"
  node scripts/web_fresh_note.mjs "$@"
  node scripts/web_sync.mjs target/debug "$@"
  node scripts/web_sync.mjs target/debug --store indexeddb "$@"
  # The note editor, blocks and tasks: here to keep the parts about as long as each other.
  node scripts/web_import.mjs "$@"
  node scripts/web_import.mjs --store indexeddb "$@"
  node scripts/web_run9_empty_probe.mjs --runs 6 "$@"
  node scripts/web_run9_empty_probe.mjs --runs 6 --store indexeddb "$@"
  node scripts/web_unavailable_probe.mjs --runs 4 --notes 3000 --throttle "$@"
  node scripts/web_unavailable_probe.mjs --runs 3 --notes 1200 --throttle --store indexeddb "$@"
  node scripts/web_preexisting_vault.mjs "$@"
  node scripts/web_preexisting_vault.mjs --store indexeddb "$@"
  node scripts/web_mobile.mjs "$@"
  node scripts/web_phone_touch.mjs
  node scripts/web_editor_polish_probe.mjs "$@"
  node --experimental-strip-types --no-warnings scripts/block_writer_property.mjs
  node scripts/web_block_editor_probe.mjs --browser chromium
  node scripts/web_formula_safety_probe.mjs
  node scripts/web_focus_rings.mjs
  node scripts/web_note_editor_probe.mjs
  node scripts/web_daily_probe.mjs
  node scripts/web_drawings_probe.mjs "$@"
  node scripts/web_drawings_probe.mjs --store indexeddb "$@"
  node scripts/web_tasks_probe.mjs
  node scripts/web_new_tasks_probe.mjs
  node scripts/web_links_probe.mjs
  # Panels, focus rings, menus, dropdowns, dates, About, the day strip and the start.
  node scripts/web_shell_menus_probe.mjs
  node scripts/web_everyday_probe.mjs
  node scripts/web_file_ops_probe.mjs
  node scripts/web_empty_lines_probe.mjs
  node scripts/web_long_note_probe.mjs
  node scripts/web_large_search_probe.mjs
  node scripts/web_search_probe.mjs "$@"
  node scripts/web_large_graph_probe.mjs --notes 1200
  node scripts/web_large_graph_probe.mjs --notes 1200 --phone
}

rest2() {
  node scripts/web_welcome.mjs "$@"
  node scripts/web_shell.mjs "$@"
  node scripts/web_shell_fixes_probe.mjs "$@"
  node scripts/web_tags_search.mjs "$@"
  node scripts/web_attachments.mjs "$@"
  # A video over 2 GB in the browser plays without being read whole.
  node scripts/web_media_probe.mjs
  # Files over 64 MB go into the vault whole, without being read whole.
  node scripts/web_long_file_probe.mjs
  node scripts/web_html_page_probe.mjs
  node scripts/web_vault_page_probe.mjs
  node scripts/web_folder_operations.mjs "$@"
  node scripts/web_folder_journal.mjs "$@"
  node scripts/web_embeds.mjs "$@"
  node scripts/web_hearth.mjs "$@"
  node scripts/web_hearth.mjs "$@" --store indexeddb
  node scripts/web_hearth_embers_1219.mjs "$@"
  node scripts/web_hearth_cards_1222.mjs
  node scripts/web_hearth_first_view_probe.mjs
  node scripts/web_hearth_arrange_probe.mjs
  node scripts/web_hearth_more_cards_probe.mjs
  node scripts/web_hearth_follow_probe.mjs
  node scripts/web_settings_about.mjs "$@"
  node scripts/web_updates_look.mjs
  node scripts/web_leave_probe.mjs
  node scripts/web_scene_probe.mjs
  node scripts/web_settings_probe.mjs "$@"
  node scripts/web_sync_page_probe.mjs "$@"
  node scripts/web_search_index_probe.mjs "$@"
  node scripts/web_fix_hearth_1214.mjs "$@"
  node scripts/web_ui_polish_1218.mjs
  node scripts/web_phone_layout_1218.mjs
  node scripts/web_new_object_direct.mjs "$@"
  node scripts/web_explorer_conventional.mjs "$@"
  node scripts/web_folder_ops_probe.mjs "$@"
  node scripts/web_ui_slice2.mjs "$@"
  node scripts/web_run13_probe.mjs "$@"
  node scripts/web_bases.mjs "$@"
  node scripts/web_new_base.mjs "$@"
  node scripts/web_large_base_probe.mjs
  node scripts/web_type_view_probe.mjs "$@"
  node scripts/web_object_shell_probe.mjs
  node scripts/web_objects_explorer_probe.mjs
  node scripts/web_object_media_probe.mjs
  node scripts/web_type_cover_probe.mjs
  node scripts/web_object_pictures_probe.mjs
  node scripts/web_objects_probe.mjs
  node scripts/web_cells_probe.mjs
  node scripts/web_object_open_probe.mjs
  node scripts/web_diagrams_probe.mjs "$@"
  node scripts/web_diagrams_probe.mjs --store indexeddb "$@"
}

# Half of what rest2 was: together they ran into the job's 30-minute limit (December 23).
rest3() {
  node scripts/web_object_pages_probe.mjs
  node scripts/web_properties_probe.mjs
  node scripts/web_error_detail_probe.mjs
  node scripts/web_ai_surfaces_probe.mjs "$@"
  node scripts/web_ai_chat_probe.mjs "$@"
  node scripts/web_ai_workspace_probe.mjs "$@"
  node scripts/web_ai_agents_probe.mjs "$@"
  node scripts/web_csv_grid.mjs
  # The formula helper, the row menu, footnotes and the annotations beside an open PDF.
  node scripts/web_grid_editor_probe.mjs
  node scripts/web_ai_tools_probe.mjs "$@"
  node scripts/web_ai_requests_probe.mjs "$@"
  node scripts/web_grid_parity.mjs "$@"
  node scripts/web_tables_grid_probe.mjs "$@"
  node scripts/web_sheet_files_probe.mjs "$@"
  node scripts/web_canvas_probe.mjs
  node scripts/web_canvas_image_probe.mjs
  # 300 cards: what one step of a zoom or a drag has the browser work out again.
  node scripts/web_canvas_speed_probe.mjs
  node scripts/web_canvas_live_probe.mjs
  node scripts/web_canvas_sharp_probe.mjs "$@"
  node scripts/web_boards_probe.mjs
  node scripts/web_writing_probe.mjs
  node scripts/web_canvas_cards_probe.mjs
  node scripts/web_canvas_graph_probe.mjs
  node scripts/web_embeds_look_probe.mjs "$@"
  node scripts/web_annotate_probe.mjs
  node scripts/web_canvas_conflict_probe.mjs --browser chromium "$@"
  node scripts/web_inbox_look_probe.mjs
  node scripts/web_inbox_suggest_probe.mjs
  # Objects made at once, template variables as chips, same names, captures read.
  node scripts/web_instant_objects_probe.mjs
  # A capture is a file named by its time, and people see its title.
  node scripts/web_capture_names_probe.mjs
  # The Inbox, tasks and daily notes by the vault's own rules.
  node scripts/web_rules_probe.mjs
  node scripts/web_left_panel_probe.mjs
  node scripts/web_panels_probe.mjs
  node scripts/web_graph_panel_probe.mjs "$@"
  node scripts/web_graph_look_probe.mjs
  node scripts/web_side_panel_probe.mjs "$@"
  node scripts/web_spacing_probe.mjs
  node scripts/web_motion_probe.mjs
  node scripts/web_headers.mjs
  node scripts/web_startup_perf.mjs --budget --only=load --vault=empty --net=fast --cpu=1 --cache=cold
  node scripts/web_startup_perf.mjs --budget --only=create --net=fast --cpu=1
  node scripts/web_boot_failure.mjs
  node scripts/web_server_keys.mjs
  node scripts/web_server_setup.mjs target/debug "$@"
  node scripts/web_ai_devices.mjs target/debug
  NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_mode.mjs target/debug
  NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_rotation.mjs target/debug
  NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_large.mjs target/debug --notes 2000
  node scripts/web_offline.mjs "$@"
  node --experimental-strip-types scripts/web_clear_site_data.mjs
  node scripts/web_conflict_resolver.mjs target/debug --store opfs
}

case "$part" in
  all)   build; spike "$@"; rest1 "$@"; rest2 "$@"; rest3 "$@" ;;
  build) build ;;
  spike) spike "$@" ;;
  rest1) rest1 "$@" ;;
  rest2) rest2 "$@" ;;
  rest3) rest3 "$@" ;;
  *) printf 'unknown --ci-part: %s\n' "$part" >&2; exit 2 ;;
esac
