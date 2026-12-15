#!/usr/bin/env bash
cd /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake || exit 90
export CARGO_TARGET_DIR=/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/target
cargo check -p pkm-sync -p pkm-vault-fs -p pkm-mesh-native
echo "CHECK_EXIT=$?"
