#!/usr/bin/env bash
set -euo pipefail

output=${1:-"$(dirname "$0")/specs"}
mkdir -p "$output"
curl -fsSL --retry 6 --retry-delay 10 --retry-all-errors https://spec.commonmark.org/0.31.2/spec.json -o "$output/commonmark.json"
curl -fsSL --retry 6 --retry-delay 10 --retry-all-errors https://raw.githubusercontent.com/github/cmark-gfm/0.29.0.gfm.13/test/spec.txt -o "$output/gfm.txt"
(
  cd "$output"
  sha256sum --check <<'HASHES'
d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20  commonmark.json
7d8e5814befec287ac116786d81ff14e0adc9b13295b4494649e995408fd871c  gfm.txt
HASHES
)
