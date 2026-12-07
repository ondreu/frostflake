"""Write the checked-in synthetic notes as raw bytes for cargo-fuzz."""
import argparse
import json
from pathlib import Path

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", nargs="?", type=Path, default=here / "fuzz/corpus/tiling")
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)

for directory in ("fixtures", "agreement"):
    for file in sorted((here / directory).glob("*.json")):
        for case in json.loads(file.read_text(encoding="utf-8")):
            (args.output / case["id"]).write_bytes(case["source"].encode("utf-8"))

for file in sorted((here.parent / "spike/corpus").iterdir()):
    (args.output / ("a0-" + file.name)).write_bytes(file.read_bytes())
