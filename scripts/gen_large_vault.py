#!/usr/bin/env python3
"""Generate a deterministic synthetic Frostflake vault for performance work.

Usage: scripts/gen_large_vault.py OUT_DIR [--notes N] [--seed S]

Writes N Markdown notes in nested folders (plus a few .base files and ~200
small attachments). The output depends only on --notes and --seed, so two
runs with the same arguments produce a byte-identical tree. English text.

Shape (with the default 10,000 notes):
- notes live under Topic*/Sub*/ folders, roughly 40 per leaf folder;
- note 0 is a heavily linked hub: the first 500 notes link to it, and the
  hub links back to many of them. The rename/backlink benchmarks use it;
- every note has YAML frontmatter (title, status, priority, due, tags),
  inline tags, a handful of wikilinks (a few to missing notes), and a few
  checkbox tasks, some with due dates.
"""
import argparse
import random
import sys
from pathlib import Path

TOPICS = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"]
SUBS = ["Overview", "Design", "Notes", "Research", "Archive", "Fieldwork"]
STATUSES = ["draft", "active", "review", "done"]
TAG_POOL = [
    "project/alpha", "project/beta", "area/home", "area/work",
    "person/alice", "person/bob", "topic/design", "topic/research",
    "urgent", "idea", "reference",
]
WORDS = (
    "the quick brown fox jumps over the lazy dog near the river bank. "
    "Project planning notes cover schedules, budgets, and review meetings. "
    "Thermal measurements were recorded during the field test in spring. "
    "The committee decided to postpone the workshop until after the audit. "
    "Supply chains for the prototype depend on reliable local vendors. "
    "Documentation quality improves when examples stay close to the code. "
    "Weekly standups keep the atlas mapping group aligned on priorities. "
    "Garden irrigation schedules follow the seasonal rainfall pattern. "
    "The archive holds contracts dating back to the founding charter. "
    "Signal processing benchmarks compare latency across packet sizes."
).split()


def sentence(rng: random.Random, n_words: int) -> str:
    words = [rng.choice(WORDS) for _ in range(n_words)]
    text = " ".join(words)
    return text[0].upper() + text[1:] + "."


def note_text(rng: random.Random, index: int, path_of, total: int) -> str:
    title = f"Note {index:05d}"
    status = rng.choice(STATUSES)
    priority = rng.randint(1, 5)
    due = f"2026-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}"
    tags = rng.sample(TAG_POOL, rng.randint(1, 3))
    lines = [
        "---",
        f"title: {title}",
        f"status: {status}",
        f"priority: {priority}",
        f"due: {due}",
        "tags:",
        *[f"  - {t}" for t in tags],
        "---",
        "",
        f"# {title}",
        "",
        sentence(rng, 18),
        "",
    ]
    # Inline tags and searchable prose.
    lines.append(" ".join(f"#{t}" for t in rng.sample(TAG_POOL, 2)) + " " + sentence(rng, 12))
    lines.append("")
    # Wikilinks: 3-6 notes, ~10% to a missing note; the first 500 notes
    # also link to the hub (index 0).
    targets = [rng.randrange(total) for _ in range(rng.randint(3, 6))]
    if rng.random() < 0.10:
        targets.append(-1)  # missing
    links = []
    for target in targets:
        if target < 0:
            links.append("[[Missing Note]]")
        else:
            links.append(f"[[{path_of(target)}]]")
    if index < 500 and index != 0:
        links.append(f"[[{path_of(0)}]]")
    lines.append("See also: " + ", ".join(links) + ".")
    lines.append("")
    # Tasks, about half with due dates.
    for k in range(rng.randint(1, 3)):
        done = "x" if rng.random() < 0.3 else " "
        line = f"- [{done}] Task {index}-{k}: {sentence(rng, 6).rstrip('.')}"
        if rng.random() < 0.5:
            line += f" 📅 2026-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}"
        lines.append(line)
    lines.append("")
    # Hub links back to its first 200 spokes.
    if index == 0:
        spokes = ", ".join(f"[[{path_of(i)}]]" for i in range(1, 201))
        lines.append("Hub spokes: " + spokes)
        lines.append("")
    lines.append(sentence(rng, 25))
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", help="output vault directory")
    parser.add_argument("--notes", type=int, default=10000)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    out = Path(args.out)
    total = args.notes
    rng = random.Random(args.seed)

    # Deterministic layout: note i lives in Topic[i%8]/Sub[(i//8)%6] with a
    # leaf bucket so folders hold ~40 notes.
    def folder_of(i: int) -> str:
        return f"{TOPICS[i % len(TOPICS)]}/{SUBS[(i // len(TOPICS)) % len(SUBS)]}/{(i // (len(TOPICS) * len(SUBS))) % 12}"

    def path_of(i: int) -> str:
        return f"{folder_of(i)}/Note {i:05d}"

    paths = {}
    for i in range(total):
        folder = out / folder_of(i)
        folder.mkdir(parents=True, exist_ok=True)
        name = f"Note {i:05d}.md"
        paths[i] = f"{folder_of(i)}/{name}"
        (folder / name).write_text(note_text(rng, i, lambda j: paths.get(j, f"Note {j:05d}"), total), encoding="utf-8")

    # A few .base files.
    bases = {
        "All tasks.base": (
            "filters:\n"
            "  and:\n"
            "    - 'status != \"done\"'\n"
            "views:\n"
            "  - type: table\n"
            "    name: Open work\n"
            "    order:\n"
            "      - file.name\n"
            "      - status\n"
            "      - due\n"
            "      - priority\n"
        ),
        "Drafts.base": (
            "filters:\n"
            "  and:\n"
            "    - 'status == \"draft\"'\n"
            "views:\n"
            "  - type: table\n"
            "    name: Drafts\n"
            "    order:\n"
            "      - file.name\n"
            "      - due\n"
        ),
    }
    for name, text in bases.items():
        (out / name).write_text(text, encoding="utf-8")

    # ~200 small attachments.
    attach = out / "Attachments"
    attach.mkdir(parents=True, exist_ok=True)
    for k in range(200):
        (attach / f"file-{k:03d}.txt").write_text(
            f"Attachment {k} of the synthetic vault.\n" + sentence(rng, 8) + "\n",
            encoding="utf-8",
        )

    print(f"generated {total} notes under {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
