#!/usr/bin/env bash
# The web app in a real browser (CI job `web`): the storage spike against
# native pkm-mcp, sync through a local sync server with a native client, and
# the welcome screen (vaults in the browser's storage).
# Needs wasm-bindgen (the version in Cargo.lock) and Playwright with Chromium.
#
#   scripts/web_checks.sh [--browser chromium|firefox|webkit]
#
# CI splits the stages over parallel jobs with --ci-part=build|spike|rest1|…|rest6.
# The rest parts take about as long as each other (about 14 minutes, December 30):
# every job says at its end how long its checks took.
# Every stage still runs, exactly once; without --ci-part the whole script runs
# in sequence (the local gate and the default CI invocation stay unchanged).
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/probes.sh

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
  node crates/pkm-syntax/harness/wasm-size.mjs apps/web/public/pkm_spell.wasm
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
  strict node scripts/web_spike.mjs target/debug/pkm-mcp "$@"
  # Sync between devices, with a relay and a native device on this machine:
  # here because rest3 ran into the job's 30-minute limit with it (December 26).
  strict node scripts/web_mesh.mjs target/debug
  strict node scripts/web_mesh.mjs target/debug --only start,scan,ways,mailbox
  strict node scripts/web_mesh.mjs target/debug --only desktop,ways,mailbox --store indexeddb
  # A private session on somebody else's computer, let in by one of two devices.
  strict node scripts/web_private_session.mjs target/debug
}

rest1() {
  strict node scripts/web_safety_net.mjs "$@"
  strict node scripts/web_safety_backup.mjs "$@"
  strict node scripts/web_vault_export_probe.mjs "$@"
  probe node scripts/web_pdf_export_probe.mjs "$@"
  strict node scripts/web_drafts.mjs "$@"
  strict node scripts/web_drafts.mjs --store indexeddb "$@"
  strict node scripts/web_drafts.mjs --store indexeddb --throttle --burst-only "$@"
  strict node scripts/web_drafts.mjs --store indexeddb --enter-lines-only "$@"
  strict node scripts/web_close_flush.mjs "$@"
  strict node scripts/web_close_flush.mjs --store indexeddb "$@"
  strict node scripts/web_fresh_note.mjs "$@"
  strict node scripts/web_sync.mjs target/debug "$@"
  strict node scripts/web_sync.mjs target/debug --store indexeddb "$@"
  # The note editor, blocks and tasks: here to keep the parts about as long as each other.
  strict node scripts/web_import.mjs "$@"
  strict node scripts/web_import.mjs --store indexeddb "$@"
  strict node scripts/web_run9_empty_probe.mjs --runs 6 "$@"
  strict node scripts/web_run9_empty_probe.mjs --runs 6 --store indexeddb "$@"
  strict node scripts/web_unavailable_probe.mjs --runs 4 --notes 3000 --throttle "$@"
  strict node scripts/web_unavailable_probe.mjs --runs 3 --notes 1200 --throttle --store indexeddb "$@"
  strict node scripts/web_preexisting_vault.mjs "$@"
  strict node scripts/web_preexisting_vault.mjs --store indexeddb "$@"
  probe node scripts/web_mobile.mjs "$@"
  probe node scripts/web_phone_touch.mjs
  probe node scripts/web_first_views_probe.mjs
  probe node scripts/web_editor_polish_probe.mjs "$@"
}

rest4() {
  strict node --experimental-strip-types --no-warnings scripts/block_writer_property.mjs
  probe node scripts/web_block_editor_probe.mjs --browser chromium
  strict node scripts/web_formula_safety_probe.mjs
  probe node scripts/web_focus_rings.mjs
  probe node scripts/web_note_editor_probe.mjs
  probe node scripts/web_spelling_probe.mjs
  probe node scripts/web_daily_probe.mjs
  probe node scripts/web_drawings_probe.mjs "$@"
  probe node scripts/web_drawings_probe.mjs --store indexeddb "$@"
  probe node scripts/web_tasks_probe.mjs
  probe node scripts/web_new_tasks_probe.mjs
  probe node scripts/web_links_probe.mjs
  probe node scripts/web_missing_links_probe.mjs
  # Panels, focus rings, menus, dropdowns, dates, About, the day strip and the start.
  probe node scripts/web_shell_menus_probe.mjs
  probe node scripts/web_everyday_probe.mjs
  strict node scripts/web_file_ops_probe.mjs
  probe node scripts/web_empty_lines_probe.mjs
  probe node scripts/web_long_note_probe.mjs
  # A letter in 6,000 lines takes no longer than in 300, and what is left out of sight keeps its place.
  probe node scripts/web_long_note_speed_probe.mjs
  strict node scripts/web_far_blocks_probe.mjs
  # A cell opened right after typing above its table holds its own text, and a letter in it changes only that cell.
  strict node scripts/web_table_after_typing_probe.mjs
  probe node scripts/web_large_search_probe.mjs
  probe node scripts/web_search_probe.mjs "$@"
  probe node scripts/web_large_graph_probe.mjs --notes 1200
  probe node scripts/web_large_graph_probe.mjs --notes 1200 --phone
  probe node scripts/web_graph_speed_probe.mjs
  probe node scripts/web_graph_card_probe.mjs
}

rest2() {
  probe node scripts/web_welcome.mjs "$@"
  probe node scripts/web_shell.mjs "$@"
  probe node scripts/web_shell_fixes_probe.mjs "$@"
  probe node scripts/web_tags_search.mjs "$@"
  probe node scripts/web_attachments.mjs "$@"
  # A video over 2 GB in the browser plays without being read whole.
  probe node scripts/web_media_probe.mjs
  strict node scripts/web_recording_probe.mjs
  # Files over 64 MB go into the vault whole, without being read whole.
  strict node scripts/web_long_file_probe.mjs
  probe node scripts/web_html_page_probe.mjs
  probe node scripts/web_vault_page_probe.mjs
  strict node scripts/web_folder_operations.mjs "$@"
  strict node scripts/web_folder_journal.mjs "$@"
  probe node scripts/web_embeds.mjs "$@"
  probe node scripts/web_hearth.mjs "$@"
  probe node scripts/web_hearth.mjs "$@" --store indexeddb
  probe node scripts/web_hearth_embers_1219.mjs "$@"
  probe node scripts/web_hearth_cards_1222.mjs
  probe node scripts/web_hearth_first_view_probe.mjs
  probe node scripts/web_hearth_arrange_probe.mjs
  probe node scripts/web_hearth_more_cards_probe.mjs
  probe node scripts/web_hearth_showcase_probe.mjs
  probe node scripts/web_hearth_follow_probe.mjs
  probe node scripts/web_settings_about.mjs "$@"
  probe node scripts/web_updates_look.mjs
  strict node scripts/web_leave_probe.mjs
  probe node scripts/web_scene_probe.mjs
  probe node scripts/web_settings_probe.mjs "$@"
  probe node scripts/web_sync_page_probe.mjs "$@"
  probe node scripts/web_search_index_probe.mjs "$@"
  probe node scripts/web_fix_hearth_1214.mjs "$@"
  probe node scripts/web_ui_polish_1218.mjs
  probe node scripts/web_phone_layout_1218.mjs
  probe node scripts/web_new_object_direct.mjs "$@"
  probe node scripts/web_explorer_conventional.mjs "$@"
  strict node scripts/web_folder_ops_probe.mjs "$@"
  probe node scripts/web_ui_slice2.mjs "$@"
  probe node scripts/web_run13_probe.mjs "$@"
  probe node scripts/web_bases.mjs "$@"
  strict node scripts/web_base_fixes_probe.mjs
  probe node scripts/web_new_base.mjs "$@"
  probe node scripts/web_large_base_probe.mjs
}

rest5() {
  probe node scripts/web_type_view_probe.mjs "$@"
  probe node scripts/web_object_shell_probe.mjs
  probe node scripts/web_objects_explorer_probe.mjs
  probe node scripts/web_object_media_probe.mjs
  probe node scripts/web_type_cover_probe.mjs
  probe node scripts/web_object_pictures_probe.mjs
  probe node scripts/web_objects_probe.mjs
  probe node scripts/web_cells_probe.mjs
  probe node scripts/web_object_open_probe.mjs
  probe node scripts/web_diagrams_probe.mjs "$@"
  probe node scripts/web_diagrams_probe.mjs --store indexeddb "$@"
}

# Half of what rest2 was: together they ran into the job's 30-minute limit (December 23).
rest3() {
  probe node scripts/web_object_pages_probe.mjs
  probe node scripts/web_properties_probe.mjs
  probe node scripts/web_error_detail_probe.mjs
  probe node scripts/web_ai_surfaces_probe.mjs "$@"
  probe node scripts/web_ai_chat_probe.mjs "$@"
  probe node scripts/web_ai_workspace_probe.mjs "$@"
  # Thirty edits in a row: none is lost, nor what is typed meanwhile, and the window goes on drawing.
  strict node scripts/web_many_edits_probe.mjs --slow 1
  probe node scripts/web_ai_agents_probe.mjs "$@"
  probe node scripts/web_csv_grid.mjs
  # The formula helper, the row menu, footnotes and the annotations beside an open PDF.
  probe node scripts/web_grid_editor_probe.mjs
  probe node scripts/web_ai_tools_probe.mjs "$@"
  probe node scripts/web_ai_requests_probe.mjs "$@"
  probe node scripts/web_grid_parity.mjs "$@"
  probe node scripts/web_tables_grid_probe.mjs "$@"
  probe node scripts/web_sheet_files_probe.mjs "$@"
  probe node scripts/web_canvas_probe.mjs
  probe node scripts/web_canvas_image_probe.mjs
  probe node scripts/web_canvas_export_probe.mjs
  # 300 cards: what one step of a zoom or a drag has the browser work out again.
  probe node scripts/web_canvas_speed_probe.mjs
  probe node scripts/web_canvas_live_probe.mjs
  probe node scripts/web_canvas_sharp_probe.mjs "$@"
  probe node scripts/web_boards_probe.mjs
  probe node scripts/web_writing_probe.mjs
  probe node scripts/web_canvas_cards_probe.mjs
  probe node scripts/web_canvas_graph_probe.mjs
}

rest6() {
  probe node scripts/web_embeds_look_probe.mjs "$@"
  probe node scripts/web_annotate_probe.mjs
  # What each version changed, compared as the file is drawn; Restore and Undo give back every byte.
  strict node scripts/web_version_history_probe.mjs
  strict node scripts/web_canvas_conflict_probe.mjs --browser chromium "$@"
  probe node scripts/web_inbox_look_probe.mjs
  probe node scripts/web_inbox_suggest_probe.mjs
  probe node scripts/web_vault_ways_probe.mjs
  probe node scripts/web_tab_bin_probe.mjs
  probe node scripts/web_file_templates_probe.mjs
  # Objects made at once, template variables as chips, same names, captures read.
  probe node scripts/web_instant_objects_probe.mjs
  # A capture is a file named by its time, and people see its title.
  probe node scripts/web_capture_names_probe.mjs
  # The Inbox, tasks and daily notes by the vault's own rules.
  probe node scripts/web_rules_probe.mjs
  probe node scripts/web_left_panel_probe.mjs
  probe node scripts/web_panels_probe.mjs
  probe node scripts/web_graph_panel_probe.mjs "$@"
  probe node scripts/web_graph_look_probe.mjs
  probe node scripts/web_side_panel_probe.mjs "$@"
  probe node scripts/web_spacing_probe.mjs
  probe node scripts/web_motion_probe.mjs
  # What moves is not laid out: no width or height is animated, and the lines of a long note are broken once.
  probe node scripts/web_movement_probe.mjs
  # The recorder in Settings, About: a file of times, and nothing of the vault in it.
  probe node scripts/web_movement_recorder_probe.mjs
  probe node scripts/web_headers.mjs
  probe node scripts/web_startup_perf.mjs --budget --only=load --vault=empty --net=fast --cpu=1 --cache=cold
  probe node scripts/web_startup_perf.mjs --budget --only=create --net=fast --cpu=1
  probe node scripts/web_boot_failure.mjs
  probe node scripts/web_server_keys.mjs
  probe node scripts/web_server_setup.mjs target/debug "$@"
  probe node scripts/web_ai_devices.mjs target/debug
  strict node scripts/web_ai_outside_probe.mjs target/debug
  strict env NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_mode.mjs target/debug
  # Every screen of a session through the own server: words, focus, room on a phone.
  probe node scripts/web_server_look_probe.mjs target/debug
  strict env NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_rotation.mjs target/debug
  strict env NODE_OPTIONS=--max-old-space-size=4096 node scripts/web_server_large.mjs target/debug --notes 2000
  probe node scripts/web_offline.mjs "$@"
  strict node --experimental-strip-types scripts/web_clear_site_data.mjs
  strict node scripts/web_conflict_resolver.mjs target/debug --store opfs
}

case "$part" in
  all)   build; spike "$@"; rest1 "$@"; rest2 "$@"; rest3 "$@"; rest4 "$@"; rest5 "$@"; rest6 "$@" ;;
  build) build ;;
  spike) spike "$@" ;;
  rest1) rest1 "$@" ;;
  rest2) rest2 "$@" ;;
  rest3) rest3 "$@" ;;
  rest4) rest4 "$@" ;;
  rest5) rest5 "$@" ;;
  rest6) rest6 "$@" ;;
  *) printf 'unknown --ci-part: %s\n' "$part" >&2; exit 2 ;;
esac
probes_done
