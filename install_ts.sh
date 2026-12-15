#!/usr/bin/env bash
cd /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/checkouts/property-editor-kinds || exit 99
export PATH=/home/linuxbrew/.linuxbrew/bin:/var/home/ondreu/.cargo/bin:$PATH
npm --prefix apps/web ci --no-audit --no-fund
echo "WEB_NPM=$?"
npm --prefix apps/desktop ci --no-audit --no-fund
echo "DESKTOP_NPM=$?"
(cd apps/desktop && npx tsc --noEmit)
echo "DESKTOP_TSC=$?"
echo ALL_DONE
