"""Compare the upstream HTML renderer against the official versioned suites."""
import argparse
import collections
import json
import re
import subprocess
from pathlib import Path


def normalize(html):
    return re.sub(r"<(br|hr|img|input)([^>]*?)(?:\s*/)?\s*>", r"<\1\2>", html).replace(
        ">\n<", "><"
    )


def gfm_extensions(spec):
    fence = chr(96) * 32
    example = re.compile(rf"^{fence} example[^\n]*\n(.*?)^\.\n(.*?)^{fence}$", re.M | re.S)
    section = re.compile(r"^## (.+)$", re.M)
    sections = list(section.finditer(spec))
    for start, end in zip(sections, sections[1:]):
        name = start[1]
        if name.endswith(" (extension)"):
            for index, match in enumerate(example.finditer(spec, start.end(), end.start()), 1):
                yield name, index, match[1].replace("→", "\t"), match[2].replace("→", "\t")


def check(renderer, mode, cases):
    totals = collections.Counter()
    passes = collections.Counter()
    commonmark_quotes = 0
    for section, number, source, expected in cases:
        totals[section] += 1
        actual = subprocess.check_output([renderer, mode], input=source.encode()).decode()
        if normalize(actual) == normalize(expected):
            passes[section] += 1
        elif mode == "commonmark" and normalize(actual) == normalize(expected).replace("&quot;", '"'):
            commonmark_quotes += 1
        else:
            print(f"{mode} {section} #{number} failed: {source!r}")
            print(f"  expected: {expected!r}\n  actual:   {actual!r}")
    for section, total in totals.items():
        print(f"{mode} {section}: {passes[section]}/{total}")
    if mode == "commonmark":
        print(f"CommonMark also matched {commonmark_quotes} examples after normalizing text quote escaping")


def check_projection(native, commonmark):
    matched = 0
    for case in commonmark:
        result = subprocess.run(
            [native, "1"], input=case["markdown"].encode(), capture_output=True
        )
        if result.returncode == 0:
            matched += 1
        else:
            print(f"Projection rejected CommonMark example {case['example']}")
    print(f"CommonMark ranges projected: {matched}/{len(commonmark)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commonmark", type=Path)
    parser.add_argument("gfm", type=Path)
    args = parser.parse_args()
    release = Path(__file__).parent.resolve() / "target/release"
    render = release / "examples/render"
    commonmark = json.loads(args.commonmark.read_text(encoding="utf-8"))
    gfm = list(gfm_extensions(args.gfm.read_text(encoding="utf-8")))
    assert len(commonmark) == 652
    assert len(gfm) == 24
    check(render, "commonmark", (
        ("0.31.2", case["example"], case["markdown"], case["html"]) for case in commonmark
    ))
    check(render, "gfm", gfm)
    check_projection(release / "pkm-syntax-spike", commonmark)
