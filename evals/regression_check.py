#!/usr/bin/env python3
"""Fast, no-LLM regression check for scripts/heuristic_audit.py and scripts/run_axe_audit.mjs.

This exists because every real bug found in this skill so far (the noscript false
positive, the muted-video false positive, the lazy-loaded-background false positive, the
title-attribute gap, the sparse-content/bot-gate issue) was caught by re-running the
scripts against known pages and comparing results — not by reading the code. This script
just automates that comparison so it happens on every change, not only when someone
remembers to do it by hand.

Usage:
    python3 regression_check.py                  # run all checks in regression-baseline.json
    python3 regression_check.py --heuristic-only  # skip automated checks (no Playwright needed)

Exit code is 0 only if every *strict* check passes. Smoke-test (non-strict) checks never
fail the run on count — they only fail if the script errored or produced invalid JSON.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
BASELINE_PATH = Path(__file__).resolve().parent / "regression-baseline.json"


def run_heuristic(url: str) -> dict:
    proc = subprocess.run(
        ["python3", str(SCRIPTS_DIR / "heuristic_audit.py"), url],
        capture_output=True, text=True, timeout=60,
    )
    return json.loads(proc.stdout)


def run_automated(url: str, tags: str) -> dict:
    proc = subprocess.run(
        ["node", str(SCRIPTS_DIR / "run_axe_audit.mjs"), url, tags],
        capture_output=True, text=True, timeout=90,
    )
    return json.loads(proc.stdout)


def check_one(check: dict) -> tuple[bool, str]:
    name = check["name"]
    mode = check["mode"]
    url = check["url"]
    try:
        if mode == "heuristic":
            result = run_heuristic(url)
        else:
            result = run_automated(url, check.get("wcag_tags", "wcag2a,wcag2aa,wcag21a,wcag21aa"))
    except Exception as e:  # noqa: BLE001 - report, don't crash the whole suite over one check
        return False, f"{name}: FAIL — script errored or produced invalid JSON: {e}"

    if result.get("error"):
        return False, f"{name}: FAIL — script reported an error: {result['error']}"

    count = len(result.get("findings", []))
    warning = result.get("content_warning")

    if "expect_content_warning" in check:
        got = warning is not None
        want = check["expect_content_warning"]
        if got != want:
            return False, (
                f"{name}: FAIL — expected content_warning to be "
                f"{'present' if want else 'absent'}, but it was {'present' if got else 'absent'}. "
                "The sparse-content guard itself may be broken."
            )

    if not check.get("strict", True):
        note = f" (content_warning present: {warning[:60]}...)" if warning else ""
        return True, f"{name}: OK (smoke test) — {count} findings, no script error{note}"

    expected = check["expected_count"]
    tolerance = check.get("tolerance", 0)
    if abs(count - expected) <= tolerance:
        return True, f"{name}: PASS — {count} findings (expected {expected} ± {tolerance})"
    return False, (
        f"{name}: FAIL — {count} findings, expected {expected} ± {tolerance}. "
        "Either a real regression, or the reference page itself changed — check by hand "
        "before assuming either way."
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--heuristic-only", action="store_true",
                         help="Skip automated (Playwright/axe) checks — useful if browsers aren't installed.")
    args = parser.parse_args()

    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    checks = baseline["checks"]
    if args.heuristic_only:
        checks = [c for c in checks if c["mode"] == "heuristic"]

    all_strict_passed = True
    for check in checks:
        passed, message = check_one(check)
        print(message)
        if check.get("strict", True) and not passed:
            all_strict_passed = False

    print()
    print("All strict checks passed." if all_strict_passed else "One or more strict checks failed — see above.")
    sys.exit(0 if all_strict_passed else 1)


if __name__ == "__main__":
    main()
