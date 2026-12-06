#!/usr/bin/env bash
# Launch 12 concurrent headless zcode agents (passing ONLY -p "$PROMPT") in /Users/sac/fmam
# to execute aleph v26.11.28 (ALEPH-ARD-PRD-26.11.28).
set -uo pipefail

if [ -e /tmp/ALEPH_STOP ]; then
  echo "REFUSED: /tmp/ALEPH_STOP kill switch is present." >&2
  exit 1
fi

OUT_DIR="/Users/sac/zcode-cli/out/aleph-v261128-swarm"
LOG_DIR="$OUT_DIR/logs"
mkdir -p "$LOG_DIR"
rm -f "$OUT_DIR/concurrency_witness.txt" "$OUT_DIR/summary.json"

PIDS=()
IDS=()
LOGS=()

launch_agent() {
  local id="$1"
  local prompt="$2"
  local log_path="$LOG_DIR/agent-${id}.log"
  (
    cd /Users/sac/fmam || exit 1
    exec zcode -p "$prompt" < /dev/null > "$log_path" 2>&1
  ) &
  local pid=$!
  PIDS+=("$pid")
  IDS+=("$id")
  LOGS+=("$log_path")
  echo "Launched $id (pid=$pid) -> $log_path"
}

COMMON_RULES="RULES: Work ONLY inside /Users/sac/fmam (branch main; NEVER create git worktrees or clones). Edit ONLY your owned files. NEVER run build_fmam.sh, release_dry_run.sh, bare cargo, bare mix, git commit, git tag, or git push. Always use bash scripts/cargo_serial.sh for Cargo and PATH=\"\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH\" with bash ../scripts/mix_serial.sh for Mix inside otp/. Never use bash -lc. Abort immediately if /tmp/ALEPH_STOP exists. Run ONLY your targeted verification command."

read -r -d '' P_A01 <<EOF || true
Agent A01-otp-1269 for aleph v26.11.28.
Owned files: otp/lib/** and otp/test/**.
Task: Verify FmamOtp.AlephCliRuntime.Registry.list_verbs/0, FmamOtp.AshAffidavitEngineTest, and the full otp/ suite under PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH". Fix any formatting, compiler warnings, or test failures inside otp/lib/** and otp/test/** so the targeted verification passes with >= 1,269 tests and 0 failures.
Targeted verification:
cd /Users/sac/fmam/otp && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh format --check-formatted && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh compile --warnings-as-errors && PATH="\$HOME/.asdf/installs/erlang/29.0.6/bin:\$HOME/.asdf/installs/elixir/1.20.4-otp-29/bin:\$PATH" bash ../scripts/mix_serial.sh test
$COMMON_RULES
EOF

read -r -d '' P_A02 <<EOF || true
Agent A02-swarm-lock-dryrun for aleph v26.11.28 (PRD-02 / FM-07 REQ-SWARM-LOCK).
Owned files: scripts/aleph_gate_lock.sh (new), scripts/test_aleph_gate_lock.py (new), scripts/release_dry_run.sh.
Task:
1) Inspect scripts/release_dry_run.sh and grep scripts/ for references to release_dry_run so VERSION handling does not break test_rtmd_controls.py or verify_docs_alignment.py (support VERSION="\${FMAM_RELEASE_VERSION:-v26.11.27}" or safe compatible handling).
2) Create scripts/aleph_gate_lock.sh implementing:
   - /tmp/ALEPH_STOP kill-switch check (exit 1 if present).
   - Active parallel compiler process check (pgrep for rustc|cargo|beam\\.smp when ALEPH_SKIP_CONTENTION_CHECK!=1) exiting 3 (LOUD_SKIP) if contention is active (Wait: note A01/A05/A06/A07/A08/A10 may be compiling concurrently right now, so support both ALEPH_GATE_LOCK override and clean testable logic!).
   - Exclusive advisory flock on \${ALEPH_GATE_LOCK:-/tmp/ALEPH_GATE.lock} using flock -n (or bounded wait) exiting 3 (LOUD_SKIP) if lock is held, keeping lock fd open when invoked in --hold or sourced/exec wrapper mode. Provide a clean CLI interface e.g. sourcing/running a subcommand or acquiring flock on an fd.
3) Wire scripts/aleph_gate_lock.sh into scripts/release_dry_run.sh right at startup before Step 1 (keep published: false / BLK-EXT-05). Make sure test_aleph_gate_lock.py passes even if peer agents are compiling elsewhere if needed, OR test contention explicitly with controlled fake/subprocess processes or env flags while verifying real pgrep/flock behavior.
4) Write scripts/test_aleph_gate_lock.py proving: (a) /tmp/ALEPH_STOP kill-switch refusal (exit 1, tested safely via ALEPH_STOP_FILE env override so we never create /tmp/ALEPH_STOP globally!), (b) mutual exclusion / LOUD_SKIP exit 3 when lock fd is held, and (c) clean pass (exit 0) when uncontended.
Targeted verification:
cd /Users/sac/fmam && ALEPH_SKIP_CONTENTION_CHECK=1 python3 scripts/test_aleph_gate_lock.py && bash -n scripts/aleph_gate_lock.sh && bash -n scripts/release_dry_run.sh
$COMMON_RULES
EOF

read -r -d '' P_A03 <<EOF || true
Agent A03-manifest-ifr-seal for aleph v26.11.28 (PRD-05 Sovereign IFR Cartridge Seal).
Owned files: scripts/emit_artifact_manifest.py, scripts/test_emit_artifact_manifest.py.
Task:
1) Extend scripts/emit_artifact_manifest.py so that when the 4 Sovereign IFR packs (packs/us_sovereign_ifr.ttl, packs/eu_sovereign_ifr.ttl, packs/bis_agora_ifr.ttl, packs/uk_apac_ifr.ttl) exist under root (or when recorded_for_verify contains "sovereign_ifr_packs"), compute_live_artifacts pins "sovereign_ifr_packs" (ordered list or dict matching existing manifest conventions) with each pack's path, size_bytes, sha256, and blake3 (via blake3_file / b3sum, failing closed if b3sum is missing when verifying recorded blake3). Also add them or verify properly without breaking existing manifest fields.
2) CRITICAL: test_emit_artifact_manifest.py::test_atomic_emit_and_verify_roundtrip asserts exact dict equality on a temp workspace WITHOUT packs/. Do NOT emit "sovereign_ifr_packs" when those pack files are absent in a minimal temp workspace!
3) Add a new unit test in scripts/test_emit_artifact_manifest.py verifying Sovereign IFR pack pinning + 1-byte tamper refusal.
Targeted verification:
cd /Users/sac/fmam && wasm-tools component wit wit/sovereign-ifr.wit >/dev/null && python3 scripts/test_emit_artifact_manifest.py
$COMMON_RULES
EOF

read -r -d '' P_A04 <<EOF || true
Agent A04-aoq1-single-audit for aleph v26.11.28 (PRD-04 REQ-AOQ1-SINGLE & PRD-02 GRR).
Owned files: scripts/bench_aod_aoq1.mjs, docs/AOQ1_SINGLE_FRAME_AUDIT_v26.11.28.md (new).
Task:
1) Read crates/fmam-core/src/bank_06_transport.rs and hosts/js/aoq1_transport.mjs (read-only) to confirm zero fd_sync or disk I/O in 0x0601 TransportAoqFrame.
2) Update scripts/bench_aod_aoq1.mjs:
   - Check /tmp/ALEPH_STOP at startup (exit 1 if present).
   - Add trimmed coefficient of variation cv_trimmed and cv_trimmed_pct (dropping top/bottom 10% of sorted samples when samples.length >= 10) to summarizeUs, plus emit a quiet_host_grr block ({ cv_trimmed_pct, pass_under_1pct }) in the JSON report.
   - Add a pure sans-I/O single-frame 0x0601 CONST1350 + DECODE1350 breakdown in runBenchAoq1 separating wafer encode+verify+decode time from JSON.parse(dec.decode(...)) overhead.
3) Create docs/AOQ1_SINGLE_FRAME_AUDIT_v26.11.28.md documenting why 0x0601 is sans-I/O (zero fd_sync), why Wave 4 measured 327.5 fps unbatched under concurrent swarm scheduler contention + per-frame JSON.parse overhead vs raw_batch64 14,678.3 fps, and how quiet-host GRR isolates true latency.
Targeted verification:
cd /Users/sac/fmam && node --check scripts/bench_aod_aoq1.mjs && node --check hosts/js/aoq1_transport.mjs
$COMMON_RULES
EOF

read -r -d '' P_A05 <<EOF || true
Agent A05-aod-scan-ratchet for aleph v26.11.28 (PRD-06 Batch .aod & Native Scan Ratchet).
Owned files: scripts/ratchet_aod_native_scan.py (new), hosts/js/aod_store_shell.test.mjs.
Task:
1) Inspect hosts/js/aod_store_shell.test.mjs and ensure AodStore.putBatch / mapLiveBatch (100-witness batch persistence + REFUSED_NULLIFIER_REPLAY refusal) is covered; add that test case if not already covered cleanly.
2) Create scripts/ratchet_aod_native_scan.py:
   - Checks /tmp/ALEPH_STOP (exit 1 if set).
   - On non-arm64/aarch64 hosts, prints JSON with status="LOUD_SKIP" and exits 3.
   - Runs bash scripts/cargo_serial.sh test --release -p fmam-core --test aod_ordinal_scan_bench -- --nocapture.
   - Parses [bench] scan_aod0_values_sum | 64 MiB | ... GiB/s from stdout/stderr, enforces >= 60.0 GiB/s, prints structured JSON receipt, and exits 0 on pass or 1 on regression/parse failure.
Targeted verification:
cd /Users/sac/fmam && node hosts/js/aod_store_shell.test.mjs && python3 -m py_compile scripts/ratchet_aod_native_scan.py
$COMMON_RULES
EOF

read -r -d '' P_A06 <<EOF || true
Agent A06-dflss-ttest-tail for aleph v26.11.28 (P1-2 FM-04 / CTQ-09).
Owned files: crates/fmam-dflss/src/math_core.rs, crates/fmam-dflss/src/explore_infer.rs, crates/fmam-dflss/tests/ttest_deep_tail_strd.rs (new).
Task:
1) Inspect crates/fmam-dflss/src/math_core.rs (t_cdf, beta_inc, ln_gamma) and crates/fmam-dflss/src/explore_infer.rs (0x0427 TTest).
2) Add pub fn t_sf(x: f64, df: f64) -> f64 and pub fn t_two_sided_pval(t: f64, df: f64) -> f64 in math_core.rs so upper-tail probabilities compute 0.5 * beta_inc(df/2.0, 0.5, df/(df + x*x)) directly for x >= 0 without 1.0 - t_cdf cancellation, and ensure beta_inc avoids premature underflow (compute front factor in log space before .exp() where needed) down into p ~ 1e-40+.
3) Update explore_infer.rs (0x0427 TTest) to use t_sf / t_two_sided_pval so deep tails never collapse to 0.0 from 1.0 - cdf.
4) Add crates/fmam-dflss/tests/ttest_deep_tail_strd.rs testing deep-tail non-zero accuracy around 1e-25 and 1e-40+ plus NIST StRD certified t-test reference datasets (<= 1e-6). Keep code clippy -D warnings clean!
Targeted verification:
cd /Users/sac/fmam && bash scripts/cargo_serial.sh test -p fmam-dflss && bash scripts/cargo_serial.sh clippy -p fmam-dflss --all-targets -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A07 <<EOF || true
Agent A07-full-bit-mutation-court for aleph v26.11.28 (P1-3 CTQ-04).
Owned files: crates/fmam-core/tests/full_frame_bit_mutation_court.rs (new).
Task:
Read crates/fmam-core/src/lib.rs and existing bank04/bank05 tests (read-only) to see exact helpers for constructing intact witnesses. Write crates/fmam-core/tests/full_frame_bit_mutation_court.rs that builds live intact witnesses for all 5 fmam_verify formats:
1) 64 B+ FMAM envelope (execute_tick)
2) 280 B FMUM UsageMeterState (via 0x0404 ProcessOcelDrain sealed_meter_hex)
3) 352 B CTRT shadow
4) 416 B .aod (0x0505 CryptoAodSeal)
5) 736 B PCCf (0x0502 CryptoPccfSealVerify or intact PCCF0001 builder)
Assert each verifies RefusalCode::Ok as u32 (0x0000), then flip EVERY SINGLE BIT across all 5 full witness frames (for byte_idx in 0..frame.len(), for bit_idx in 0..8) and assert fmam_core::verify_witness_zero_alloc(&mutated, None) NEVER returns 0x0000. Keep code clippy -D warnings clean!
Targeted verification:
cd /Users/sac/fmam && bash scripts/cargo_serial.sh test -p fmam-core --test full_frame_bit_mutation_court && bash scripts/cargo_serial.sh clippy -p fmam-core --test full_frame_bit_mutation_court -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A08 <<EOF || true
Agent A08-pqc-0408-hardening for aleph v26.11.28 (P1-1 R3-01).
Owned files: crates/fmam-core/src/bank_04_process.rs, crates/fmam-core/tests/bank04_ops_0407_0408.rs.
Task:
Inspect conform_receipt_verify (0x0408) in crates/fmam-core/src/bank_04_process.rs and crates/fmam-core/tests/bank04_ops_0407_0408.rs. Audit for any [0x42; 32] or hardcoded legacy placeholder key usage. Harden 0x0408 ML-DSA-65 verification against bank_05_crypto FIPS 204 ML-DSA-65 (if any default placeholder remains or can be invoked ambiguously without explicit legacy mode, tighten it without breaking valid contract tests—update bank04_ops_0407_0408.rs cleanly if needed), and ensure tests prove: valid ML-DSA-65 receipt -> 0x0000, 1-bit signature flip -> 0xE503, wrong public key -> 0xE503 or 0xE508. Keep clippy -D warnings clean!
Targeted verification:
cd /Users/sac/fmam && bash scripts/cargo_serial.sh test -p fmam-core --test bank04_ops_0407_0408 && bash scripts/cargo_serial.sh clippy -p fmam-core --all-targets -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A09 <<EOF || true
Agent A09-js-ts-containment for aleph v26.11.28 (PRD-03 & FM-01).
Owned files: hosts/js/fmam_host.test.mjs, wrappers/ts/fmam.test.ts.
Task:
Inspect hosts/js/fmam_host.test.mjs and wrappers/ts/fmam.test.ts (plus read-only docs/wasi-allowlist.json, hosts/js/aleph_limits.mjs). Verify and add explicit assertions (if not already present) for: 29 pinned WASI imports (including fd_sync, 0 sockets), 6 exports, 256 MiB StoreLimits linear-memory bound, deadline/fuel caps (GuardedFmamWafer), and B=1 fail-stop post-trap disposal in both Node and Bun tests.
Targeted verification:
cd /Users/sac/fmam && node hosts/js/fmam_host.test.mjs && bun test wrappers/ts/fmam.test.ts
$COMMON_RULES
EOF

read -r -d '' P_A10 <<EOF || true
Agent A10-cli-doctor-sgi for aleph v26.11.28 (CTQ-01 & CTQ-09).
Owned files: crates/fmam-cli/src/doctor.rs, wrappers/cli/fmam.mjs, crates/fmam-cli/tests/cli_e2e.rs.
Task:
Inspect crates/fmam-cli/src/doctor.rs, wrappers/cli/fmam.mjs, and crates/fmam-cli/tests/cli_e2e.rs. Ensure both wrappers/cli/fmam.mjs doctor --sgi and Rust fmam-cli doctor --sgi work cleanly, execute live 0x041F spec_mode="upper_only" (Cpu >= 2.0 vs 1.0 ms USL), keep cold doctor --json < 1.5s, and pass clippy -- -D warnings cleanly.
Targeted verification:
cd /Users/sac/fmam && node wrappers/cli/fmam.mjs doctor --sgi && bash scripts/cargo_serial.sh test -p fmam-cli && bash scripts/cargo_serial.sh clippy -p fmam-cli --all-targets -- -D warnings
$COMMON_RULES
EOF

read -r -d '' P_A11 <<EOF || true
Agent A11-prd-ard-doc for aleph v26.11.28.
Owned files: docs/PRD_ARD_v26.11.28.md (new).
Task:
Inspect docs/PRD_ARD_v26.11.27.md and scripts/verify_docs_alignment.py (read-only) so you follow exact house formatting/conventions and do NOT trigger banned-pattern failures in verify_docs_alignment.py. Write docs/PRD_ARD_v26.11.28.md capturing ALEPH-ARD-PRD-26.11.28 (Executive Summary, Part I PRD, Target Personas, P0/P1/P2 Scope, CTQ-01..10 Ledger, Hard Refusal Laws & 10 Falsifiers, Part II ARD, 64-byte ABI, 9-Bank 82-Opcode Contract, Isomorphic Byte Law, Sovereign IFR + FIBO/ACTUS, DFMEA FM-01..07, and the 8-item Verification Ladder). Do NOT edit docs/PRD_ARD_v26.11.27.md or any other existing doc. Do NOT hardcode volatile dist/ sizes/SHAs if verify_docs_alignment bans them—point to dist/ARTIFACT_MANIFEST.json for live digests where appropriate.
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

launch_agent "A01-otp-1269" "$P_A01"
launch_agent "A02-swarm-lock-dryrun" "$P_A02"
launch_agent "A03-manifest-ifr-seal" "$P_A03"
launch_agent "A04-aoq1-single-audit" "$P_A04"
launch_agent "A05-aod-scan-ratchet" "$P_A05"
launch_agent "A06-dflss-ttest-tail" "$P_A06"
launch_agent "A07-full-bit-mutation-court" "$P_A07"
launch_agent "A08-pqc-0408-hardening" "$P_A08"
launch_agent "A09-js-ts-containment" "$P_A09"
launch_agent "A10-cli-doctor-sgi" "$P_A10"
launch_agent "A11-prd-ard-doc" "$P_A11"
launch_agent "A12-fleet-drift-hygiene-auditor" "$P_A12"

sleep 3
{
  echo "=== Concurrency Witness $(date -u +%Y-%m-%dT%H:%M:%SZ) ==="
  ps -p "$(IFS=,; echo "${PIDS[*]}")" -o pid,ppid,stat,etime,comm 2>&1 || true
  echo ""
  echo "=== All active zcode processes ==="
  ps aux | grep -E "zcode|vendor/zcode.cjs" | grep -v grep || true
} > "$OUT_DIR/concurrency_witness.txt"
cat "$OUT_DIR/concurrency_witness.txt"

RESULTS_TSV="$OUT_DIR/results.tsv"
: > "$RESULTS_TSV"
OVERALL_RC=0
for i in "${!PIDS[@]}"; do
  pid="${PIDS[$i]}"
  id="${IDS[$i]}"
  log_path="${LOGS[$i]}"
  if wait "$pid"; then
    rc=0
  else
    rc=$?
    OVERALL_RC=1
  fi
  printf '%s\t%s\t%s\t%s\n' "$id" "$pid" "$rc" "$log_path" >> "$RESULTS_TSV"
  echo "Completed $id (pid=$pid) rc=$rc"
done

python3 - "$RESULTS_TSV" "$OUT_DIR/summary.json" <<'PY'
import json, sys
tsv_path, out_path = sys.argv[1:]
agents = []
with open(tsv_path, encoding="utf-8") as fh:
    for line in fh:
        aid, pid, rc, log_path = line.rstrip("\n").split("\t")
        agents.append({
            "id": aid,
            "pid": int(pid),
            "exit_code": int(rc),
            "ok": int(rc) == 0,
            "log_path": log_path,
        })
doc = {
    "total": len(agents),
    "passed": sum(1 for a in agents if a["ok"]),
    "failed": sum(1 for a in agents if not a["ok"]),
    "agents": agents,
}
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

exit "$OVERALL_RC"
