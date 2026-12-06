# Chicago Test Purity Sweep Audit (`NC-01`..`NC-06`)

- Scanned files: **271** (`tests=254`, `packs=17`)
- `CHICAGO_PURE`: **148** | Flagged for deep remediation: **123**
- Static CI Ratchet Standing: **`ALIVE`** (`0` CI violations, `530.03 ms`)

## Summary Counts Table

| Code | Flagged Files |
| --- | ---: |
| `NC-01` | 18 |
| `NC-02` | 58 |
| `NC-03` | 0 |
| `NC-04` | 10 |
| `NC-05` | 7 |
| `NC-06` | 54 |

## Disjoint-Lane Remediation Batches

- **`lane-browser-hosts`** (1 files): `hosts/browser/aleph_v27_shell.test.mjs`
- **`lane-crates-tests`** (9 files): `crates/fmam-cli/tests/oem_a2a_mcp_contract.rs`, `crates/fmam-core/tests/aod_cross_repo_vectors.rs`, `crates/fmam-core/tests/aod_ordinal_scan_bench.rs`, `crates/fmam-core/tests/arrow_window_self_describing.rs`, `crates/fmam-core/tests/bank08_wire.rs`, `crates/fmam-core/tests/common/seat_as01.rs` ...
- **`lane-js-hosts`** (5 files): `hosts/js/arrow_slab.test.mjs`, `hosts/js/ash_popcorn.test.mjs`, `hosts/js/beam_ash_resource.test.mjs`, `hosts/js/beam_dfcm_shell.test.mjs`, `hosts/js/seat_as01.test.mjs`
- **`lane-otp-ash`** (11 files): `otp/test/ash_a2a_webmcp_projection_test.exs`, `otp/test/ash_action_server_fault_test.exs`, `otp/test/ash_actors_edge_test.exs`, `otp/test/ash_affidavit_engine_test.exs`, `otp/test/ash_ceiling_policy_test.exs`, `otp/test/ash_domain_real_libs_test.exs` ...
- **`lane-otp-servers`** (49 files): `otp/test/actor_test.exs`, `otp/test/actuator_projection_test.exs`, `otp/test/aleph_cli_registry_test.exs`, `otp/test/aleph_integration_test.exs`, `otp/test/aleph_protocol_binary_codec_test.exs`, `otp/test/aleph_protocol_test.exs` ...
- **`lane-otp-workflows`** (6 files): `otp/test/actuator_rtmd_edge_test.exs`, `otp/test/kanban_host_race_test.exs`, `otp/test/rtmd_governor_ctq_test.exs`, `otp/test/rtmd_server_chaos_test.exs`, `otp/test/rtmd_server_test.exs`, `otp/test/smalt_raid_actor_test.exs`
- **`lane-playwright`** (3 files): `tests/playwright/tier1_kanban_webmcp_wafer_court.spec.ts`, `tests/playwright/tier1_oem_webmcp_subapps_court.spec.ts`, `tests/playwright/tier3_npu_local.spec.ts`
- **`lane-scripts`** (14 files): `scripts/test_aleph_gate_lock.py`, `scripts/test_compress_browser_assets.mjs`, `scripts/test_emit_artifact_manifest.py`, `scripts/test_factory_controls.py`, `scripts/test_gate_5b_stale.py`, `scripts/test_gate_6_lock_budget.py` ...
- **`lane-tests-e2e`** (23 files): `tests/e2e_dx/lib/harness.mjs`, `tests/e2e_dx/lib/nist_vectors.mjs`, `tests/e2e_dx/run_e2e.mjs`, `tests/e2e_dx/tier1/f01_brotli_sums.mjs`, `tests/e2e_dx/tier1/f02_loader_fetch.mjs`, `tests/e2e_dx/tier1/f03_license_split.mjs` ...
- **`lane-wrappers`** (2 files): `wrappers/aleph_loop.test.mjs`, `wrappers/ts/arrow_slab.test.ts`
