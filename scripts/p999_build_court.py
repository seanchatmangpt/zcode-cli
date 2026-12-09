#!/usr/bin/env python3
"""
Fail-closed OS monotonic clock watchdog & N=1,000 APFS CoW perturbation court.
Enforces p99.9 <= 5,000.0 ms (0xE532 / GATE_P999_EXCEEDED) on macOS Darwin arm64.
Zero mocks, zero #[ignore]/.skip, zero rm -rf, zero JSON config files.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import pathlib
import statistics
import subprocess
import sys
import time
from typing import Any

REFUSAL_CODE = "0xE532"
REFUSAL_NAME = "GATE_P999_EXCEEDED"
REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

COW_DIRS = [
    "src",
    "bin",
    "packages",
    "scripts",
    "test",
    "ontology",
    "receipts",
    "docs",
]
COW_FILES = [
    "package.json",
    "tsdown.config.ts",
    "tsconfig.json",
    "zcode-cli.toml",
    "setting.example.json",
    "provider.example.json",
    "zcode-runtime.lock.json",
    "Justfile",
    "HANDWRITTEN.md",
    "AGENTS.md",
]
SYMLINK_DIRS = ["node_modules", "vendor"]


def safe_remove_tree(target: pathlib.Path, allowed_parent: pathlib.Path) -> None:
    """Bounded directory removal without invoking rm -rf."""
    abs_target = target.resolve()
    abs_allowed = allowed_parent.resolve()
    if abs_target != abs_allowed and not str(abs_target).startswith(str(abs_allowed) + os.sep):
        raise RuntimeError(f"Refusing to clean path outside {abs_allowed}: {abs_target}")
    if not abs_target.exists() and not abs_target.is_symlink():
        return
    if abs_target.is_symlink() or abs_target.is_file():
        abs_target.unlink()
        return
    for root, dirs, files in os.walk(abs_target, topdown=False, followlinks=False):
        r = pathlib.Path(root)
        for name in files:
            (r / name).unlink()
        for name in dirs:
            d = r / name
            if d.is_symlink():
                d.unlink()
            else:
                d.rmdir()
    abs_target.rmdir()


def blake3_hex(paths: list[pathlib.Path]) -> str:
    """Compute aggregate BLAKE3 digest via b3sum or python blake3 module."""
    try:
        import blake3  # type: ignore

        h = blake3.blake3()
        for p in sorted(paths):
            if p.is_file():
                h.update(str(p.relative_to(REPO_ROOT)).encode("utf-8"))
                h.update(b"\0")
                h.update(p.read_bytes())
                h.update(b"\0")
        return h.hexdigest()
    except ImportError:
        existing = [str(p) for p in sorted(paths) if p.is_file()]
        proc = subprocess.run(["b3sum", "--no-names", *existing], capture_output=True, text=True, check=True)
        import hashlib

        return hashlib.sha256(proc.stdout.encode("utf-8")).hexdigest()


def run_timed(cmd: list[str], cwd: pathlib.Path) -> tuple[int, int, str, str]:
    t0 = time.perf_counter_ns()
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    elapsed_ns = time.perf_counter_ns() - t0
    return proc.returncode, elapsed_ns, proc.stdout, proc.stderr


def cmd_gate(args: argparse.Namespace) -> int:
    cmd = list(args.cmd)
    if cmd and cmd[0] == "--":
        cmd = cmd[1:]
    if not cmd:
        print("ERROR: gate requires -- <command...>", file=sys.stderr)
        return 2
    budget_ns = int(args.budget_ms * 1_000_000)
    rc, elapsed_ns, out, err = run_timed(cmd, REPO_ROOT)
    elapsed_ms = elapsed_ns / 1e6
    if out:
        sys.stdout.write(out)
    if err:
        sys.stderr.write(err)
    if rc != 0:
        print(
            f"FAIL [{args.label}]: command exited rc={rc} in {elapsed_ms:.2f} ms cmd={cmd}",
            file=sys.stderr,
        )
        return rc
    if elapsed_ns > budget_ns:
        print(
            f"REFUSAL {REFUSAL_CODE} {REFUSAL_NAME} [{args.label}]: "
            f"elapsed={elapsed_ms:.2f} ms > budget={args.budget_ms:.2f} ms cmd={cmd}",
            file=sys.stderr,
        )
        return 1
    print(f"PASS [{args.label}]: elapsed={elapsed_ms:.2f} ms <= {args.budget_ms:.2f} ms (budget margin {args.budget_ms - elapsed_ms:.2f} ms)")
    return 0


def cmd_smoke(args: argparse.Namespace) -> int:
    budget_ns = int(args.budget_ms * 1_000_000)
    t0 = time.perf_counter_ns()
    steps = [
        ("build:launcher", ["bun", "run", "build:launcher"]),
        ("ocel:verify", ["bun", "run", "ocel:verify"]),
        ("unit:fast-court", ["bun", "test", "test/ocel-redaction.test.ts", "test/p999-iteration-court.test.ts"]),
    ]
    timings_ms: dict[str, float] = {}
    for label, cmd in steps:
        rc, step_ns, out, err = run_timed(cmd, REPO_ROOT)
        step_ms = step_ns / 1e6
        timings_ms[label] = round(step_ms, 2)
        if rc != 0:
            sys.stdout.write(out)
            sys.stderr.write(err)
            print(f"FAIL [p999-smoke:{label}]: rc={rc} elapsed={step_ms:.2f} ms", file=sys.stderr)
            return rc
    total_ns = time.perf_counter_ns() - t0
    total_ms = total_ns / 1e6
    if total_ns > budget_ns:
        print(
            f"REFUSAL {REFUSAL_CODE} {REFUSAL_NAME} [p999-smoke]: "
            f"total={total_ms:.2f} ms > budget={args.budget_ms:.2f} ms breakdown={timings_ms}",
            file=sys.stderr,
        )
        return 1
    print(f"PASS [p999-smoke]: total={total_ms:.2f} ms <= {args.budget_ms:.2f} ms breakdown={timings_ms}")
    return 0


def create_cow_lane(sandbox_root: pathlib.Path, lane_id: int) -> pathlib.Path:
    lane_dir = sandbox_root / f"lane-{lane_id:02d}"
    if lane_dir.exists():
        safe_remove_tree(lane_dir, sandbox_root)
    lane_dir.mkdir(parents=True, exist_ok=True)
    for d in COW_DIRS:
        s = REPO_ROOT / d
        if s.exists():
            subprocess.run(["cp", "-cR", str(s), str(lane_dir / d)], check=True)
    for f in COW_FILES:
        s = REPO_ROOT / f
        if s.exists():
            subprocess.run(["cp", "-c", str(s), str(lane_dir / f)], check=True)
    for sym in SYMLINK_DIRS:
        s = REPO_ROOT / sym
        if s.exists():
            (lane_dir / sym).symlink_to(s)
    return lane_dir


def run_perturbation_lane(
    lane_id: int,
    lane_dir: pathlib.Path,
    indices: list[int],
) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    leaf_path = lane_dir / "src/config-paths.ts"
    leaf_orig = leaf_path.read_text(encoding="utf-8")

    abi_path = lane_dir / "src/ocel-tap.ts"
    abi_orig = abi_path.read_text(encoding="utf-8")

    ttl_path = lane_dir / "ontology/zcode-loop.ttl"
    ttl_orig = ttl_path.read_text(encoding="utf-8")

    for idx in indices:
        cohort_idx = idx % 4
        if cohort_idx == 0:
            cohort = "leaf-kernel-perturbations"
            t0 = time.perf_counter_ns()
            leaf_path.write_text(f"{leaf_orig}\n// leaf-perturb-{idx}\n", encoding="utf-8")
            p1 = subprocess.run(["bun", "run", "build:launcher"], cwd=lane_dir, capture_output=True, text=True)
            p2 = subprocess.run(["bun", "test", "test/ocel-redaction.test.ts"], cwd=lane_dir, capture_output=True, text=True)
            elapsed_ns = time.perf_counter_ns() - t0
            rc = 0 if (p1.returncode == 0 and p2.returncode == 0) else (p1.returncode or p2.returncode)
            err = (p1.stderr + p2.stderr)[-300:] if rc != 0 else ""
        elif cohort_idx == 1:
            cohort = "shared-abi-perturbations"
            t0 = time.perf_counter_ns()
            abi_path.write_text(f"// abi-docstring-perturb-{idx}\n{abi_orig}", encoding="utf-8")
            p1 = subprocess.run(["bun", "run", "build:launcher"], cwd=lane_dir, capture_output=True, text=True)
            p2 = subprocess.run(["bun", "test", "test/ocel-redaction.test.ts"], cwd=lane_dir, capture_output=True, text=True)
            elapsed_ns = time.perf_counter_ns() - t0
            rc = 0 if (p1.returncode == 0 and p2.returncode == 0) else (p1.returncode or p2.returncode)
            err = (p1.stderr + p2.stderr)[-300:] if rc != 0 else ""
        elif cohort_idx == 2:
            cohort = "ontology-projector-perturbations"
            t0 = time.perf_counter_ns()
            ttl_path.write_text(f"{ttl_orig}\n# ontology-perturb-{idx}\n", encoding="utf-8")
            # Exercise copyIfChanged mtime preservation + real OCEL verification
            p1 = subprocess.run(
                [
                    "bun",
                    "-e",
                    (
                        "import { copyIfChanged } from './scripts/gen-ocel.ts'; "
                        "import { statSync } from 'node:fs'; "
                        "const s1 = statSync('src/generated/ocel.ts').mtimeMs; "
                        "const c = copyIfChanged('src/generated/ocel.ts', 'src/generated/ocel.ts'); "
                        "const s2 = statSync('src/generated/ocel.ts').mtimeMs; "
                        "if (c || s1 !== s2) process.exit(2);"
                    ),
                ],
                cwd=lane_dir,
                capture_output=True,
                text=True,
            )
            p2 = subprocess.run(["bun", "run", "ocel:verify"], cwd=lane_dir, capture_output=True, text=True)
            elapsed_ns = time.perf_counter_ns() - t0
            rc = 0 if (p1.returncode == 0 and p2.returncode == 0) else (p1.returncode or p2.returncode)
            err = (p1.stderr + p2.stderr)[-300:] if rc != 0 else ""
        else:
            cohort = "mode-switch-perturbations"
            mode = (idx // 4) % 4
            t0 = time.perf_counter_ns()
            if mode == 0:
                cmd = ["bun", "run", "build:launcher"]
            elif mode == 1:
                cmd = ["bun", "test", "test/p999-iteration-court.test.ts"]
            elif mode == 2:
                cmd = ["bun", "test", "test/ocel-redaction.test.ts"]
            else:
                cmd = ["bun", "run", "ocel:verify"]
            p = subprocess.run(cmd, cwd=lane_dir, capture_output=True, text=True)
            elapsed_ns = time.perf_counter_ns() - t0
            rc = p.returncode
            err = p.stderr[-300:] if rc != 0 else ""

        records.append({
            "sample_index": idx,
            "lane": lane_id,
            "cohort": cohort,
            "elapsed_ns": elapsed_ns,
            "elapsed_ms": round(elapsed_ns / 1e6, 3),
            "rc": rc,
            "err": err,
        })

    # Restore mutated files in CoW lane
    leaf_path.write_text(leaf_orig, encoding="utf-8")
    abi_path.write_text(abi_orig, encoding="utf-8")
    ttl_path.write_text(ttl_orig, encoding="utf-8")
    return records


def run_mutant_checks(lane_dir: pathlib.Path) -> tuple[int, int, list[dict[str, Any]]]:
    """Inject 20 real logic mutants in isolated CoW lane and prove 100% kill rate."""
    mutants: list[dict[str, Any]] = []

    ocel_tap = lane_dir / "src/ocel-tap.ts"
    ocel_tap_orig = ocel_tap.read_text(encoding="utf-8")
    ocel_mutations = [
        ("export function redactSecrets(text: string): string {", "export function redactSecrets(text: string): string {\n  return text; // M01"),
        ("if (!containsUnredactedSecretsOrPii(ocelText, options)) {", "if (true) { // M02"),
        ("const diskDoc: OcelDoc = { ...doc, events: [], objects: [] };", "const diskDoc: OcelDoc = { ...doc }; // M03"),
        ("const scrubbed = redactComplianceData(fields, { redactPii: false }) as Record<string, unknown>;", "const scrubbed = fields as Record<string, unknown>; // M04"),
        ("if (workOrderIri) out.workOrderIri = workOrderIri;", "if (identity.workOrderIri) out.workOrderIri = identity.workOrderIri; // M05"),
        ("if (containsUnredactedSecretsOrPii(ocelText, opts)) return true;", "if (false) return true; // M06"),
        ("return containsUnredactedSecretsOrPii(JSON.stringify(receiptFields), opts);", "return false; // M07"),
        ("return sanitizeLeaseIdentity(identity, defaultLeaseRedactOptions);", "return identity; // M08"),
        ("if (safe.workOrderIri) out.work_order_iri = safe.workOrderIri;", "if (identity.workOrderIri) out.work_order_iri = identity.workOrderIri; // M09"),
        ("return { diskDoc, ocelText: stubText, redactionOk: false };", "return { diskDoc: doc, ocelText, redactionOk: true }; // M10"),
    ]
    for idx, (old, new) in enumerate(ocel_mutations, 1):
        assert old in ocel_tap_orig, f"Mutant M{idx:02d} target missing in ocel-tap.ts: {old}"
        mutated = ocel_tap_orig.replace(old, new, 1)
        ocel_tap.write_text(mutated, encoding="utf-8")
        p = subprocess.run(["bun", "test", "test/ocel-redaction.test.ts"], cwd=lane_dir, capture_output=True, text=True)
        killed = p.returncode != 0
        mutants.append({"mutant_id": f"M{idx:02d}", "target": "src/ocel-tap.ts", "killed": killed, "rc": p.returncode})
    ocel_tap.write_text(ocel_tap_orig, encoding="utf-8")

    gen_ocel = lane_dir / "scripts/gen-ocel.ts"
    gen_ocel_orig = gen_ocel.read_text(encoding="utf-8")
    gen_mutations = [
        ("if (Buffer.compare(prevHash, nextHash) === 0 && Buffer.compare(prevBytes, nextBytes) === 0) {", "if (false) { // M11"),
        ("return false;\n      }", "return true; // M12\n      }"),
        ("if (existsSync(destPath)) {", "if (false) { // M13"),
        ("writeFileSync(destPath, nextBytes);\n  return true;", "writeFileSync(destPath, nextBytes);\n  return false; // M14"),
        ("(changed ? updated : skipped).push(to);", "skipped.push(to); // M15"),
        ("(changed ? updated : skipped).push(to);", "updated.push(to); // M16"),
        ("const changed = copyIfChanged(src, destFile);", "cpSync(src, destFile); const changed = true; // M17"),
        ("if (prevBytes.length === nextBytes.length) {", "if (prevBytes.length !== nextBytes.length) { // M18"),
        ("export function copyIfChanged(srcPath: string, destPath: string): boolean {", "export function copyIfChanged(srcPath: string, destPath: string): boolean {\n  return true; // M19"),
        ("export function copyIfChanged(srcPath: string, destPath: string): boolean {", "export function copyIfChanged(srcPath: string, destPath: string): boolean {\n  return false; // M20"),
    ]
    for offset, (old, new) in enumerate(gen_mutations, 11):
        assert old in gen_ocel_orig, f"Mutant M{offset:02d} target missing in gen-ocel.ts: {old}"
        mutated = gen_ocel_orig.replace(old, new, 1)
        gen_ocel.write_text(mutated, encoding="utf-8")
        p = subprocess.run(["bun", "test", "test/p999-iteration-court.test.ts"], cwd=lane_dir, capture_output=True, text=True)
        killed = p.returncode != 0
        mutants.append({"mutant_id": f"M{offset:02d}", "target": "scripts/gen-ocel.ts", "killed": killed, "rc": p.returncode})
    gen_ocel.write_text(gen_ocel_orig, encoding="utf-8")

    killed_count = sum(1 for m in mutants if m["killed"])
    return killed_count, len(mutants), mutants


def compute_stats(ns_values: list[int]) -> dict[str, float]:
    sorted_ms = sorted(v / 1e6 for v in ns_values)
    n = len(sorted_ms)
    if n == 0:
        return {"count": 0}
    mean_ms = statistics.fmean(sorted_ms)
    sigma_ms = statistics.pstdev(sorted_ms) if n > 1 else 0.0
    cs2 = (sigma_ms / mean_ms) ** 2 if mean_ms > 0 else 0.0

    def pct(p: float) -> float:
        idx = min(n - 1, max(0, math.ceil(p * n) - 1))
        return round(sorted_ms[idx], 3)

    return {
        "count": n,
        "min_ms": round(sorted_ms[0], 3),
        "p50_ms": pct(0.50),
        "p90_ms": pct(0.90),
        "p99_ms": pct(0.99),
        "p999_ms": pct(0.999),
        "max_ms": round(sorted_ms[-1], 3),
        "mean_ms": round(mean_ms, 3),
        "sigma_ms": round(sigma_ms, 3),
        "cs2": round(cs2, 6),
    }


def cmd_court(args: argparse.Namespace) -> int:
    sandbox_root = pathlib.Path(args.sandbox_root)
    sandbox_root.mkdir(parents=True, exist_ok=True)
    samples = int(args.samples)
    lanes = max(1, int(args.lanes))
    budget_ms = float(args.budget_ms)

    print(f"Preparing {lanes} APFS CoW sandboxes via cp -cR under {sandbox_root} ...")
    lane_dirs = [create_cow_lane(sandbox_root, i) for i in range(1, lanes + 1)]

    sharded: list[list[int]] = [[] for _ in range(lanes)]
    for idx in range(samples):
        sharded[idx % lanes].append(idx)

    all_records: list[dict[str, Any]] = []
    t_wall0 = time.perf_counter_ns()
    with concurrent.futures.ThreadPoolExecutor(max_workers=lanes) as pool:
        futures = [
            pool.submit(run_perturbation_lane, i + 1, lane_dirs[i], sharded[i])
            for i in range(lanes)
        ]
        for fut in concurrent.futures.as_completed(futures):
            all_records.extend(fut.result())
    wall_ms = (time.perf_counter_ns() - t_wall0) / 1e6

    all_records.sort(key=lambda r: r["sample_index"])
    failures = [r for r in all_records if r["rc"] != 0]

    killed, total_mutants, mutant_rows = run_mutant_checks(lane_dirs[0])

    # Cleanup CoW lanes safely (no rm -rf)
    for d in lane_dirs:
        safe_remove_tree(d, sandbox_root)

    global_stats = compute_stats([r["elapsed_ns"] for r in all_records])
    by_cohort: dict[str, dict[str, float]] = {}
    for cohort in [
        "leaf-kernel-perturbations",
        "shared-abi-perturbations",
        "ontology-projector-perturbations",
        "mode-switch-perturbations",
    ]:
        vals = [r["elapsed_ns"] for r in all_records if r["cohort"] == cohort]
        by_cohort[cohort] = compute_stats(vals)

    samples_out = sandbox_root.parent / "wave4-samples.json"
    samples_out.write_text(
        json.dumps(
            {
                "global_stats": global_stats,
                "by_cohort": by_cohort,
                "failures": failures,
                "mutants_killed": killed,
                "mutants_total": total_mutants,
                "mutants": mutant_rows,
                "wall_ms": round(wall_ms, 2),
                "samples": all_records,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    p999_ms = global_stats["p999_ms"]
    standing = "ALIVE" if (not failures and killed == total_mutants and p999_ms <= budget_ms) else "REFUSED"
    pin_paths = [
        REPO_ROOT / "Justfile",
        REPO_ROOT / "scripts/p999_build_court.py",
        REPO_ROOT / "scripts/gen-ocel.ts",
        REPO_ROOT / "scripts/sub5s-p999-iteration-court.js",
        REPO_ROOT / "docs/build-physics-lock.toml",
    ]
    b3 = blake3_hex(pin_paths)

    receipt_lines = [
        "# Wave 4 Empirical N=1,000 Perturbation Court Receipt",
        'schema = "zcode.p999-iteration-receipt/1"',
        f'standing = "{standing}"',
        f'refusal_code = "{REFUSAL_CODE if standing != "ALIVE" else "NONE"}"',
        'platform = "darwin-arm64"',
        f"lanes = {lanes}",
        'cow_strategy = "cp -cR"',
        f"budget_ms = {budget_ms}",
        f"total_samples = {len(all_records)}",
        f"clean_failures = {len(failures)}",
        f"mutants_killed = {killed}",
        f"mutants_total = {total_mutants}",
        f"total_court_wall_ms = {round(wall_ms, 2)}",
        f'pin_blake3 = "{b3}"',
        "",
        "[order_statistics]",
        f'min_ms = {global_stats["min_ms"]}',
        f'p50_ms = {global_stats["p50_ms"]}',
        f'p90_ms = {global_stats["p90_ms"]}',
        f'p99_ms = {global_stats["p99_ms"]}',
        f'p999_ms = {global_stats["p999_ms"]}',
        f'max_ms = {global_stats["max_ms"]}',
        f'mean_ms = {global_stats["mean_ms"]}',
        f'sigma_ms = {global_stats["sigma_ms"]}',
        f'cs2 = {global_stats["cs2"]}',
        "",
    ]
    for cname, st in by_cohort.items():
        receipt_lines.extend([
            f'[cohorts."{cname}"]',
            f'count = {st["count"]}',
            f'min_ms = {st["min_ms"]}',
            f'p50_ms = {st["p50_ms"]}',
            f'p90_ms = {st["p90_ms"]}',
            f'p99_ms = {st["p99_ms"]}',
            f'p999_ms = {st["p999_ms"]}',
            f'max_ms = {st["max_ms"]}',
            "",
        ])

    receipt_path = pathlib.Path(args.receipt)
    if not receipt_path.is_absolute():
        receipt_path = REPO_ROOT / receipt_path
    receipt_path.parent.mkdir(parents=True, exist_ok=True)
    receipt_path.write_text("\n".join(receipt_lines), encoding="utf-8")

    print(
        f"COURT {standing}: N={len(all_records)} p50={global_stats['p50_ms']}ms "
        f"p99={global_stats['p99_ms']}ms p99.9={p999_ms}ms max={global_stats['max_ms']}ms "
        f"mutants={killed}/{total_mutants} failures={len(failures)} wall={wall_ms:.1f}ms -> {receipt_path}"
    )

    if failures:
        print(f"FAIL: {len(failures)} clean perturbation cycles failed: {failures[:3]}", file=sys.stderr)
        return 1
    if killed != total_mutants:
        print(f"FAIL: mutant kill rate {killed}/{total_mutants} < 100%", file=sys.stderr)
        return 1
    if p999_ms > budget_ms:
        print(
            f"REFUSAL {REFUSAL_CODE} {REFUSAL_NAME}: empirical p99.9={p999_ms}ms > {budget_ms}ms",
            file=sys.stderr,
        )
        return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Fail-closed p99.9 <= 5000ms monotonic court")
    sub = parser.add_subparsers(dest="subcmd", required=True)

    p_gate = sub.add_parser("gate")
    p_gate.add_argument("--budget-ms", type=float, default=5000.0)
    p_gate.add_argument("--label", default="gate")
    p_gate.add_argument("cmd", nargs=argparse.REMAINDER)

    p_smoke = sub.add_parser("smoke")
    p_smoke.add_argument("--budget-ms", type=float, default=5000.0)

    p_court = sub.add_parser("court")
    p_court.add_argument("--samples", type=int, default=1000)
    p_court.add_argument("--lanes", type=int, default=8)
    p_court.add_argument("--budget-ms", type=float, default=5000.0)
    p_court.add_argument("--sandbox-root", default="/tmp/sub5s-court/zcode-cli/cow-lanes")
    p_court.add_argument("--receipt", default="docs/p999-iteration-receipt.toml")

    args = parser.parse_args()
    if args.subcmd == "gate":
        return cmd_gate(args)
    if args.subcmd == "smoke":
        return cmd_smoke(args)
    if args.subcmd == "court":
        return cmd_court(args)
    return 2


if __name__ == "__main__":
    sys.exit(main())
