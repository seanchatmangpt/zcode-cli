#!/usr/bin/env python3
"""Deterministic A02 survey: ggen-marketplace governance audit -> .zcode/survey/marketplace_topology.toml"""
import glob, os, re, subprocess

ROOT = "/Users/sac/ggen-marketplace"
OUT = os.path.join(ROOT, ".zcode", "survey", "marketplace_topology.toml")
os.makedirs(os.path.dirname(OUT), exist_ok=True)

head = subprocess.check_output(["git", "-C", ROOT, "rev-parse", "HEAD"], text=True).strip()
allowed_keys = {"name", "version", "description"}

extra_key_packs = []
pack_files = sorted(glob.glob(os.path.join(ROOT, "packs", "*", "pack.toml")))
for pf in pack_files:
    in_pack = False
    keys = set()
    for line in open(pf, encoding="utf-8", errors="ignore"):
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("["):
            in_pack = (s == "[pack]")
            continue
        if in_pack and "=" in s:
            keys.add(s.split("=", 1)[0].strip())
    extras = sorted(keys - allowed_keys)
    if extras:
        extra_key_packs.append(f"{os.path.relpath(pf, ROOT)}:{','.join(extras)}")

ask_gates = []
for rq in sorted(glob.glob(os.path.join(ROOT, "**", "gates", "*.rq"), recursive=True)):
    if any(skip in rq for skip in ("/.git/", "/target/", "/node_modules/")):
        continue
    txt = open(rq, encoding="utf-8", errors="ignore").read()
    if re.search(r"^\s*ASK\b", txt, re.MULTILINE | re.IGNORECASE):
        ask_gates.append(os.path.relpath(rq, ROOT))

ns_gate = os.path.join(ROOT, "gates", "000_forbid_private_namespaces.rq")
shui_admitted = False
if os.path.exists(ns_gate):
    shui_admitted = "http://www.w3.org/ns/shacl-ui/" in open(ns_gate, encoding="utf-8", errors="ignore").read()

with open(OUT, "w", encoding="utf-8") as f:
    f.write(f'head_sha = "{head}"\n')
    f.write(f"pack_count = {len(pack_files)}\n")
    f.write(f"extra_key_pack_count = {len(extra_key_packs)}\n")
    f.write(f"ask_gate_count = {len(ask_gates)}\n")
    f.write(f"shui_admitted = {'true' if shui_admitted else 'false'}\n")
    f.write(f"extra_key_packs = {extra_key_packs!r}\n".replace("'", '"'))
    f.write(f"ask_gates = {ask_gates!r}\n".replace("'", '"'))

print(f"A02_OK packs={len(pack_files)} extra_keys={len(extra_key_packs)} ask_gates={len(ask_gates)} shui={shui_admitted}")
