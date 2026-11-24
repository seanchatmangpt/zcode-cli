#!/usr/bin/env python3
"""Deterministic A01 survey: ~/ggen topology & GGEN_BIN ancestry -> .zcode/survey/ggen_topology.toml"""
import os, subprocess

ROOT = "/Users/sac/ggen"
OUT = os.path.join(ROOT, ".zcode", "survey", "ggen_topology.toml")
os.makedirs(os.path.dirname(OUT), exist_ok=True)

head = subprocess.check_output(["git", "-C", ROOT, "rev-parse", "HEAD"], text=True).strip()
dirty = [l for l in subprocess.check_output(["git", "-C", ROOT, "status", "--porcelain"], text=True).splitlines() if l.strip()]
anc = subprocess.run(["git", "-C", ROOT, "merge-base", "--is-ancestor", "fd4f99bbd", "HEAD"]).returncode == 0
ggen_bin = os.environ.get("GGEN_BIN", "")
powl_bridge = os.path.join(ROOT, "crates", "bcinr-pddl", "src", "powl_bridge.rs")
ggen_mcp = os.path.join(ROOT, "target", "debug", "ggen-mcp")

with open(OUT, "w", encoding="utf-8") as f:
    f.write(f'head_sha = "{head}"\n')
    f.write(f"dirty_count = {len(dirty)}\n")
    f.write(f"descends_from_fd4f99bbd = {'true' if anc else 'false'}\n")
    f.write(f'ggen_bin = "{ggen_bin}"\n')
    f.write(f"powl_bridge_exists = {'true' if os.path.exists(powl_bridge) else 'false'}\n")
    f.write(f"ggen_mcp_built = {'true' if os.path.exists(ggen_mcp) else 'false'}\n")

print(f"A01_OK head={head[:9]} dirty={len(dirty)} ancestor={anc} ggen_mcp={os.path.exists(ggen_mcp)}")
