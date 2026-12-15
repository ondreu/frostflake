#!/usr/bin/env bash
cd /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/checkouts/property-editor-kinds || exit 99
export PATH=/home/linuxbrew/.linuxbrew/bin:/var/home/ondreu/.cargo/bin:$PATH
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
set +e
scripts/check.sh
code=$?
set -e
echo "CHECK_EXIT=$code"
echo CHECK_DONE
