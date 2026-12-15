#!/usr/bin/env bash
cd /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake || exit 90
export CARGO_TARGET_DIR=/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/target
fail=0
cargo fmt --all -- --check
c=$?; echo "FMT_EXIT=$c"; [ "$c" -ne 0 ] && fail=1
cargo clippy -p pkm-sync -p pkm-vault-fs -p pkm-mesh -p pkm-mesh-native --all-targets -- -D warnings
c=$?; echo "CLIPPY_EXIT=$c"; [ "$c" -ne 0 ] && fail=1
cargo test -p pkm-sync -p pkm-vault-fs -p pkm-mesh -p pkm-mesh-native
c=$?; echo "TEST_EXIT=$c"; [ "$c" -ne 0 ] && fail=1
cargo build -p pkm-sync-server -p pkm-sync-native
c=$?; echo "BUILD_EXIT=$c"; [ "$c" -ne 0 ] && fail=1
python3 scripts/sync_two_vaults.py "$CARGO_TARGET_DIR/debug"
c=$?; echo "TWO_VAULTS_EXIT=$c"; [ "$c" -ne 0 ] && fail=1
echo "GATE_FAIL=$fail"
exit "$fail"
