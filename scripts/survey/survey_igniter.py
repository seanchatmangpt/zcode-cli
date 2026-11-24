#!/usr/bin/env python3
"""Deterministic A03 survey: ~/ggen_igniter sync, generated/ dirs, & clock purity -> .zcode/survey/igniter_topology.toml"""
import os, re, subprocess

ROOT = "/Users/sac/ggen_igniter"
SKIP = {".git", "_build", "deps", "node_modules"}
OUT = os.path.join(ROOT, ".zcode", "survey", "igniter_topology.toml")
os.makedirs(os.path.dirname(OUT), exist_ok=True)

head = subprocess.check_output(["git", "-C", ROOT, "rev-parse", "HEAD"], text=True).strip()
gen_dirs = []
clock_hits = []

for root, dirs, files in os.walk(ROOT):
    dirs[:] = [d for d in dirs if d not in SKIP]
    if os.path.basename(root) == "generated":
        gen_dirs.append(os.path.relpath(root, ROOT))
    if root.startswith(os.path.join(ROOT, "lib")):
        for fn in files:
            if fn.endswith(".ex"):
                p = os.path.join(root, fn)
                txt = open(p, encoding="utf-8", errors="ignore").read()
                if re.search(r"DateTime\.utc_now|System\.os_time", txt):
                    clock_hits.append(os.path.relpath(p, ROOT))

pack_lock = os.path.exists(os.path.join(ROOT, "ggen_igniter.pack.lock"))
with open(OUT, "w", encoding="utf-8") as f:
    f.write(f'head_sha = "{head}"\n')
    f.write(f"pack_lock_exists = {'true' if pack_lock else 'false'}\n")
    f.write(f"generated_dir_count = {len(gen_dirs)}\n")
    f.write(f"clock_hit_count = {len(clock_hits)}\n")
    f.write(f"generated_dirs = {gen_dirs!r}\n".replace("'", '"'))
    f.write(f"clock_hits = {clock_hits!r}\n".replace("'", '"'))

print(f"A03_OK head={head[:9]} gen_dirs={len(gen_dirs)} clock_hits={len(clock_hits)} pack_lock={pack_lock}")
