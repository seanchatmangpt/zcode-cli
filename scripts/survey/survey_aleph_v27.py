#!/usr/bin/env python3
"""Deterministic Wave 0 survey for Aleph v27.1.1 (PGM-A1..PGM-A7) -> out/aleph-v27-build/survey.json."""
import hashlib
import json
import os
import subprocess
from pathlib import Path

FMAM = Path("/Users/sac/fmam")
ARCUS = Path("/Users/sac/arcus")
SMALT = Path("/Users/sac/smalt")
XAAS = Path("/Users/sac/xaas")
OUT = Path("/Users/sac/zcode-cli/out/aleph-v27-build/survey.json")


def git_head(repo: Path) -> str:
    return subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


wasm_path = FMAM / "dist" / "fmam.wasm"
br_path = FMAM / "dist" / "fmam.wasm.br"

survey = {
    "schema": "aleph.v27.survey/1",
    "repos": {
        "fmam": {"path": str(FMAM), "head": git_head(FMAM)},
        "arcus": {"path": str(ARCUS), "head": git_head(ARCUS) if ARCUS.exists() else None},
        "smalt": {"path": str(SMALT), "head": git_head(SMALT) if SMALT.exists() else None},
        "xaas": {"path": str(XAAS), "head": git_head(XAAS)},
    },
    "wafer": {
        "wasm_exists": wasm_path.exists(),
        "wasm_bytes": wasm_path.stat().st_size if wasm_path.exists() else 0,
        "wasm_sha256": sha256_file(wasm_path) if wasm_path.exists() else None,
        "br_exists": br_path.exists(),
        "br_bytes": br_path.stat().st_size if br_path.exists() else 0,
    },
    "artifacts": {
        "wit_fmam_exists": (FMAM / "wit" / "fmam.wit").exists(),
        "wit_aleph_exists": (FMAM / "wit" / "aleph.wit").exists(),
        "doctor_rs_exists": (FMAM / "crates" / "fmam-cli" / "src" / "doctor.rs").exists(),
        "browser_shell_exists": (FMAM / "hosts" / "browser" / "index.html").exists(),
        "workbook_runner_exists": (FMAM / "docs" / "dflss-workbook" / "run_workbook.mjs").exists(),
        "xaas_ocel_validate_exists": (XAAS / "lib" / "mix" / "tasks" / "xaas.ocel_validate.ex").exists(),
        "xaas_work_orders_exists": (XAAS / "docs" / "sjira" / "v27.1.1" / "work-orders.ttl").exists(),
    },
}

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(survey, indent=2) + "\n", encoding="utf-8")

print(
    f"ALEPH_V27_SURVEY_OK fmam={survey['repos']['fmam']['head'][:9]} "
    f"wasm_bytes={survey['wafer']['wasm_bytes']} br_bytes={survey['wafer']['br_bytes']} "
    f"wit_aleph={survey['artifacts']['wit_aleph_exists']} "
    f"xaas_orders={survey['artifacts']['xaas_work_orders_exists']}"
)
