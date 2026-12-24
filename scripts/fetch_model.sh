#!/bin/sh
# Fetch the default retrieval model into the cache read by pkm-mcp and desktop.
# Files come from pinned Hugging Face revisions and are checked against SHA-256;
# a mismatch removes the file and fails. Search never downloads on its own.
#
# Usage: scripts/fetch_model.sh [cache directory]
# The cache defaults to $PKM_MODEL_CACHE, then ~/.cache/rust-pkm-models.
set -eu

cache=${1:-${PKM_MODEL_CACHE:-$HOME/.cache/rust-pkm-models}}
repo=hotchpotch/bekko-embedding-v1-a8m
revision=c721113d59a1d91b447450324f51c4b3332c924a
directory="$cache/$(echo "$repo" | sed 's|/|--|')/$revision"

fetch() {
    relative=$1
    expected=$2
    target="$directory/$relative"
    if [ ! -f "$target" ]; then
        mkdir -p "$(dirname "$target")"
        curl --fail --location --silent --show-error \
            --retry 6 --retry-delay 10 --retry-all-errors \
            --output "$target.partial" \
            "https://huggingface.co/$repo/resolve/$revision/$relative"
        mv "$target.partial" "$target"
    fi
    actual=$(sha256sum "$target" | cut -d' ' -f1)
    if [ "$actual" != "$expected" ]; then
        rm -f "$target"
        echo "$relative: SHA-256 $actual, expected $expected" >&2
        exit 1
    fi
    echo "verified $target"
}

fetch onnx/model.onnx 96d8cc6199e96357b21b2fb12f6d7ffd2d4abc7b182fe94b5468fbd6dc819af7
fetch tokenizer.json 8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392
