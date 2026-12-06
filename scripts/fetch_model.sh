#!/bin/sh
# Fetch the default retrieval model into the cache read by pkm-mcp and desktop.
# Files come from pinned Hugging Face revisions and are checked against SHA-256;
# a mismatch removes the file and fails. Search never downloads on its own.
#
# Usage: scripts/fetch_model.sh [cache directory]
# The cache defaults to $PKM_MODEL_CACHE, then ~/.cache/rust-pkm-models.
set -eu

cache=${1:-${PKM_MODEL_CACHE:-$HOME/.cache/rust-pkm-models}}
repo=Snowflake/snowflake-arctic-embed-xs
revision=d8c86521100d3556476a063fc2342036d45c106f
directory="$cache/$(echo "$repo" | sed 's|/|--|')/$revision"

fetch() {
    relative=$1
    expected=$2
    target="$directory/$relative"
    if [ ! -f "$target" ]; then
        mkdir -p "$(dirname "$target")"
        curl --fail --location --silent --show-error \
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

fetch onnx/model_quantized.onnx e6aa5e656466a73d7c3111e9a3378bd13e5b93af30eaac2b3f13fd56692589a1
fetch tokenizer.json 91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854
