"""Draws the evaluation sample from a finished run (SPEC §7).

Usage: python3 scripts/evaluation_sample.py [base_url] [seed]

Reads every library the latest finished run flagged (any category but
UP_TO_DATE, plus no errors), sorts them by name in byte order, and draws 30
with a fixed seed, so anyone can draw the same sample again from the same run.
"""

import json
import random
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "https://cdnjs-doctor.jotacbravo.workers.dev"
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 20261204
SIZE = 30
CATEGORIES = [
    "NON_SEMVER_UPSTREAM", "PRERELEASE_BLOCKING", "MISTAGGED_VERSION", "IGNORED_BY_CONFIG",
    "SOURCE_BROKEN", "SKIPPED_OLDER_RELEASE", "UNKNOWN", "QUEUE_LAG",
    "FILEMAP_NO_MATCH", "AHEAD_OF_UPSTREAM_LATEST",
]


def get(path):
    request = urllib.request.Request(BASE + path, headers={"User-Agent": "cdnjs-doctor-evaluation"})
    return json.load(urllib.request.urlopen(request, timeout=60))


items, dates = [], set()
for category in CATEGORIES:
    page = get(f"/api/libraries?category={category}&limit=500")
    dates.add(page["date"])
    items += page["items"]
if len(dates) != 1:
    sys.exit(f"results span several runs: {sorted(dates)}")

items.sort(key=lambda i: i["name"].encode())
sample = random.Random(SEED).sample(items, SIZE)
print(json.dumps({"date": dates.pop(), "population": len(items), "seed": SEED, "sample": sample}, indent=2))
