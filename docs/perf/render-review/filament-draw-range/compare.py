"""Measure two draw_range executables, or summarize previously saved paired runs."""

import argparse
import csv
from pathlib import Path
from statistics import median
import subprocess
import sys

CASES = ("indexed", "nonindexed", "shared", "switch")
FIELDS = ("pair", "first", "case", "build", "handle_changes", "submit_us", "drained_us")


def sample(args, build, case):
    binary = getattr(args, build)
    if args.serial:
        command = ["adb", "-s", args.serial, "shell", f"LD_LIBRARY_PATH={Path(binary).parent}", binary]
    else:
        command = [str(Path(binary).resolve())]
    trial = subprocess.run(command + [args.backend, case], check=True, stdout=subprocess.PIPE,
                           text=True, timeout=60)
    values = [line.split(",") for line in trial.stdout.splitlines() if line.startswith("sample,")]
    if len(values) != 21 or any(row[1:3] != [case, "512"] for row in values):
        raise ValueError(f"Incomplete run for {build} {case}")
    changes = {int(row[3]) for row in values}
    if len(changes) != 1:
        raise ValueError(f"Inconsistent handle counts for {build} {case}")
    return [changes.pop(), *(median(float(row[k]) for row in values) for k in (4, 5))]


def run(args):
    with args.file.open("x", newline="") as output:
        writer = csv.writer(output, lineterminator="\n")
        writer.writerow(FIELDS)
        for pair in range(11):
            order = ("base", "patch") if pair % 2 else ("patch", "base")
            for case in CASES:
                for build in order:
                    result = sample(args, build, case)
                    if pair:
                        writer.writerow([pair, order[0], case, build, *result])
            output.flush()
            print(f"{args.backend}: finished pair {pair} of 10", file=sys.stderr)


def summarize(path):
    with path.open(newline="") as data:
        rows = list(csv.DictReader(data))
    print(path, "  Median per 512 calls, base to patch (microseconds)")
    for case in CASES:
        def values(build, field):
            series = [r for r in rows if r["case"] == case and r["build"] == build]
            if [int(r["pair"]) for r in series] != list(range(1, 11)):
                raise ValueError(f"Expected ten pairs for {case} {build}")
            return [float(r[field]) for r in series]

        print(f"{case:11}", end="")
        for field in ("handle_changes", "submit_us", "drained_us"):
            base, patch = (values(build, field) for build in ("base", "patch"))
            a, b = median(base), median(patch)
            if field == "handle_changes":
                print(f"  handles {a:3.0f} -> {b:3.0f}", end="")
            else:
                wins = sum(y < x for x, y in zip(base, patch))
                print(f"  {field} {a:.2f} -> {b:.2f} ({100 * (b / a - 1):+.1f}%, "
                      f"lower in {wins}/10)", end="")
        print()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--backend", choices=("noop", "gl", "metal", "vk"))
    parser.add_argument("--base")
    parser.add_argument("--patch")
    parser.add_argument("--serial", help="Android device serial. Use absolute paths on the device.")
    options = parser.parse_args()
    if any((options.backend, options.base, options.patch, options.serial)):
        if not all((options.backend, options.base, options.patch)):
            parser.error("Provide --backend, --base and --patch together.")
        run(options)
    summarize(options.file)
