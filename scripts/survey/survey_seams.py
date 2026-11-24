#!/usr/bin/env python3
"""Deterministic A04 survey: cross-repo ggen.toml FM-CONFIG-101 & seam contract -> .zcode/survey/seams_contract.toml"""
import os, re

REPOS = ["/Users/sac/ggen", "/Users/sac/ggen-marketplace", "/Users/sac/ggen_igniter"]
SKIP = {".git", "target", "_build", "deps", "node_modules", ".elixir_ls"}
OUT = "/Users/sac/ggen_igniter/.zcode/survey/seams_contract.toml"
os.makedirs(os.path.dirname(OUT), exist_ok=True)

ggen_tomls = []
packs_violations = []

for repo in REPOS:
    for root, dirs, files in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP]
        if "ggen.toml" in files:
            p = os.path.join(root, "ggen.toml")
            ggen_tomls.append(p)
            txt = open(p, encoding="utf-8", errors="ignore").read()
            if re.search(r"^\s*\[packs\.", txt, re.MULTILINE):
                packs_violations.append(p)

pack_lock = "/Users/sac/ggen_igniter/ggen_igniter.pack.lock"
with open(OUT, "w", encoding="utf-8") as f:
    f.write(f"ggen_toml_count = {len(ggen_tomls)}\n")
    f.write(f"fm_config_101_violations_count = {len(packs_violations)}\n")
    f.write(f"pack_lock_exists = {'true' if os.path.exists(pack_lock) else 'false'}\n")
    f.write(f"fm_config_101_violations = {packs_violations!r}\n".replace("'", '"'))

print(f"A04_OK ggen_tomls={len(ggen_tomls)} fm_config_101={len(packs_violations)} pack_lock={os.path.exists(pack_lock)}")
