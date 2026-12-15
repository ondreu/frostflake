#!/usr/bin/env bash
cd /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/checkouts/property-editor-kinds || exit 99
export PATH=/var/home/ondreu/.cargo/bin:$PATH
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
commands=(
  'cargo test --locked -p pkm-retrieval --test property_editor_kinds'
  'cargo test --locked -p pkm-vault-fs --test objects a_property_edit_with_a_wrong_declared_kind_writes_no_vault_file'
  'cargo test --locked -p pkm-web property_edit_tests'
)
for cmd in "${commands[@]}"; do
  echo "=== $cmd"
  bash -c "$cmd"
  echo "EXIT=$?"
done
echo ALL_DONE
