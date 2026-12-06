#!/usr/bin/env bash
# Retry the 6 rate-limited (429) lanes from aleph v26.11.28 in 2 waves of 3 concurrent zcode agents
# (strictly `-p "$PROMPT"`, zero extra CLI flags or args).
set -uo pipefail

if [ -e /tmp/ALEPH_STOP ]; then
  echo "REFUSED: /tmp/ALEPH_STOP kill switch is present." >&2
  exit 1
fi

OUT_DIR="/Users/sac/zcode-cli/out/aleph-v261128-swarm"
LOG_DIR="$OUT_DIR/logs"
mkdir -p "$LOG_DIR"

COMMON_RULES="RULES: Work ONLY inside /Users/sac/fmam (branch main; NEVER create git worktrees or clones). Edit ONLY your owned files. NEVER run build_fmam.sh, release_dry_run.sh, bare cargo, bare mix, git commit, git tag, or git push. Always use bash scripts/cargo_serial.sh for Cargo and PATH=\"\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH\" with bash ../scripts/mix_serial.sh for Mix inside otp/. Never use bash -lc. Abort immediately if /tmp/ALEPH_STOP exists. Run ONLY your targeted verification command."

read -r -d '' P_A01 <<EOF || true
Agent A01-otp-1269 for aleph v26.11.28.
Owned files: otp/lib/** and otp/test/**.
Task: Verify FmamOtp.AlephCliRuntime.Registry.list_verbs/0, FmamOtp.AshAffidavitEngineTest, and the full otp/ suite under PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH". Fix any formatting, compiler warnings, or test failures inside otp/lib/** and otp/test/** so the targeted verification passes with >= 1,269 tests and 0 failures.
Targeted verification:
cd /Users/sac/fmam/otp && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh format --check-formatted && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh compile --warnings-as-errors && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh test
$COMMON_RULES
EOF

read -r -d '' P_A03 <<EOF || true
Agent A03-manifest-ifr-seal for aleph v26.11.28 (PRD-05 Sovereign IFR Cartridge Seal).
Owned files: scripts/emit_artifact_manifest.py, scripts/test_emit_artifact_manifest.py.
Task:
1) Extend scripts/emit_artifact_manifest.py so that when the 4 Sovereign IFR packs (packs/us_sovereign_ifr.ttl, packs/eu_sovereign_ifr.ttl, packs/bis_agora_ifr.ttl, packs/uk_apac_ifr.ttl) exist under root (or when recorded_for_verify contains "sovereign_ifr_packs"), compute_live_artifacts pins "sovereign_ifr_packs" with each pack's path, size_bytes, sha256, and blake3 (via blake3_file / b3sum, failing closed if b3sum is missing when verifying recorded blake3). Also run emit_artifact_manifest.py --root /Users/sac/fmam at the end if clean so dist/ARTIFACT_MANIFEST.json stays consistent with current scripts/emit_artifact_manifest.py.
2) CRITICAL: test_emit_artifact_manifest.py::test_atomic_emit_and_verify_roundtrip asserts exact dict equality on a temp workspace WITHOUT packs/. Do NOT emit "sovereign_ifr_packs" when those pack files are absent in a minimal temp workspace!
3) Add a new unit test in scripts/test_emit_artifact_manifest.py verifying Sovereign IFR pack pinning + 1-byte tamper refusal.
Targeted verification:
cd /Users/sac/fmam && wasm-tools component wit wit/sovereign-ifr.wit >/dev/null && python3 scripts/test_emit_artifact_manifest.py && python3 scripts/emit_artifact_manifest.py --root /Users/sac/fmam && python3 scripts/emit_artifact_manifest.py --root /Users/sac/fmam --verify
$COMMON_RULES
EOF

read -r -d '' P_A06 <<EOF || true
Agent A06-dflss-ttest-tail for aleph v26.11.28 (P1-2 FM-04 / CTQ-09).
Owned files: crates/fmam-dflss/src/math_core.rs, crates/fmam-dflss/src/explore_infer.rs, crates/fmam-dflss/tests/ttest_deep_tail_strd.rs (new).
Task:
1) Inspect crates/fmam-dflss/src/math_core.rs (t_cdf, beta_inc, ln_gamma) and crates/fmam-dflss/src/explore_infer.rs (0x0427 TTest).
2) Add pub fn t_sf(x: f64, df: f64) -> f64 and pub fn t_two_sided_pval(t: f64, df: f64) -> f64 in math_core.rs so upper-tail probabilities compute 0.5 * beta_inc(df/2.0, 0.5, df/(df + x*x)) directly for x >= 0 without 1.0 - t_cdf cancellation, and ensure beta_inc avoids premature underflow down into p ~ 1e-40+.
3) Update explore_infer.rs (0x0427 TTest) to use t_sf / t_two_sided_pval so deep tails never collapse to 0.0 from 1.0 - cdf.
4) Add crates/fmam-dflss/tests/ttest_deep_tail_strd.rs testing deep-tail non-zero accuracy around 1e-25 and 1e-40+ plus NIST StRD certified t-test reference datasets (<= 1e-6). Keep clippy -D warnings clean!
Targeted verification:
cd /Users/sac/fmam && bash scripts/cargo_serial.sh test -p fmam-dflss && bash scripts/cargo_serial.sh clippy -p fmam-dflss --all-targets -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A08 <<EOF || true
Agent A08-pqc-0408-hardening for aleph v26.11.28 (P1-1 R3-01).
Owned files: crates/fmam-core/src/bank_04_process.rs, crates/fmam-core/tests/bank04_ops_0407_0408.rs.
Task:
Inspect conform_receipt_verify (0x0408) in crates/fmam-core/src/bank_04_process.rs and crates/fmam-core/tests/bank04_ops_0407_0408.rs. Audit for any [0x42; 32] or hardcoded legacy placeholder key usage. Harden 0x0408 ML-DSA-65 verification against bank_05_crypto FIPS 204 ML-DSA-65 (if any default placeholder remains or can be invoked ambiguously without explicit legacy mode, tighten it cleanly and keep tests in bank04_ops_0407_0408.rs passing, adding tests proving valid ML-DSA-65 receipt -> 0x0000, 1-bit signature flip -> 0xE503, wrong public key -> 0xE503 or 0xE508). Keep clippy -D warnings clean!
Targeted verification:
cd /Users/sac/fmam && bash scripts/cargo_serial.sh test -p fmam-core --test bank04_ops_0407_0408 && bash scripts/cargo_serial.sh clippy -p fmam-core --test bank04_ops_0407_0408 -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A11 <<EOF || true
Agent A11-prd-ard-doc for aleph v26.11.28.
Owned files: docs/PRD_ARD_v26.11.28.md (new).
Task:
Inspect docs/PRD_ARD_v26.11.27.md, docs/wasi-allowlist.json (verify exact pinned symbol count: 28 vs PRD 29), and scripts/verify_docs_alignment.py (read-only) so you follow exact house formatting/conventions and do NOT trigger banned-pattern failures in verify_docs_alignment.py. Write docs/PRD_ARD_v26.11.28.md capturing ALEPH-ARD-PRD-26.11.28 (Executive Summary, Part I PRD, Target Personas, P0/P1/P2 Scope, CTQ-01..10 Ledger, Hard Refusal Laws & 10 Falsifiers, Part II ARD, 64-byte ABI, 9-Bank 82-Opcode Contract, Isomorphic Byte Law, Sovereign IFR + FIBO/ACTUS, DFMEA FM-01..07, and the 8-item Verification Ladder). Note accurately where live repo truth has 28 pinned WASI imports vs 29. Do NOT edit docs/PRD_ARD_v26.11.27.md or any other existing doc. Do NOT hardcode volatile dist/ sizes/SHAs if verify_docs_alignment bans them—point to dist/ARTIFACT_MANIFEST.json.
Targeted verification:
cd /Users/sac/fmam && test -s docs/PRD_ARD_v26.11.28.md && python3 scripts/verify_docs_alignment.py
$COMMON_RULES
EOF

read -r -d '' P_A12 <<EOF || true
Agent A12-fleet-drift-hygiene-auditor for aleph v26.11.28.
Owned files: NONE in /Users/sac/fmam (strictly READ-ONLY in /Users/sac/fmam). Write report ONLY to /Users/sac/zcode-cli/out/aleph-v261128-swarm/A12-audit.json.
Task:
Run independent read-only audits inside /Users/sac/fmam and save structured JSON receipt (with exit code, stdout summary, timestamp, git HEAD) to /Users/sac/zcode-cli/out/aleph-v261128-swarm/A12-audit.json covering:
1) python3 -I scripts/gate_6_fleet_court.py --bit-identity-only --json
2) python3 scripts/check_pplan_parity.py && python3 scripts/check_pplan_parity.py --self-test
3) python3 scripts/verify_rtmd_program_hygiene.py
4) python3 scripts/serde_json_ratchet.py
5) python3 scripts/acceptance_contract_gate.py check-no-worktrees --repo /Users/sac/fmam
6) node --test tests/sovereign_ifr_fibo_court.mjs
$COMMON_RULES
EOF

run_wave() {
  local -a pids=() ids=() logs=()
  while [ "$#" -gt 0 ]; do
    local id="$1" prompt="$2"
    shift 2
    local log_path="$LOG_DIR/agent-${id}-retry.log"
    (
      cd /Users/sac/fmam || exit 1
      exec zcode -p "$prompt" < /dev/null > "$log_path" 2>&1
    ) &
    local pid=$!
    pids+=("$pid")
    ids+=("$id")
    logs+=("$log_path")
    echo "Retry launched $id (pid=$pid)"
  done
  local fail=0
  for i in "${!pids[@]}"; do
    if wait "${pids[$i]}"; then
      echo "Retry completed ${ids[$i]} rc=0"
    else
      echo "Retry completed ${ids[$i]} rc=$?"
      fail=1
    fi
  done
  return "$fail"
}

RC=0
run_wave "A01-otp-1269" "$P_A01" "A03-manifest-ifr-seal" "$P_A03" "A06-dflss-ttest-tail" "$P_A06" || RC=1
run_wave "A08-pqc-0408-hardening" "$P_A08" "A11-prd-ard-doc" "$P_A11" "A12-fleet-drift-hygiene-auditor" "$P_A12" || RC=1
exit "$RC"
