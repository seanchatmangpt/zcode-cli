# HFP2 VSM & Governor Map: `zcode-cli` vs `Tai.ViableCliGovernor`

- **Agent / Wave / Target:** `H039` | `W4` | `zcode-cli:HFP2_VSM_GOVERNOR_MAP.md`
- **Standing:** `PARTIAL_ALIVE`
- **GA Eligible:** `false` (`ga_eligible = false`)
- **Authority Ceiling (`zcode-cli`):** `"OBSERVE" | "SELECT" | "CONSTRUCT"` (excludes `"DO"`; see [`src/adapters/types.ts`](../src/adapters/types.ts))
- **Refusal-Code Authority:** [`/Users/sac/sjira/rules/graphlaw/refusal_registry.toml`](file:///Users/sac/sjira/rules/graphlaw/refusal_registry.toml) (single source of truth; no local code minting)
- **Observed Repo HEADs (2026-12-20):** `zcode-cli` `b11dc99` · `tai` `9bea9ff` · `sjira` `8153d17`
- **Quarantine Respect:** `/Users/sac/fmam` (N09) inspected read-only; zero edits to `fmam`, `GENESIS.ttl`, `GALL.ttl`, `planlaw/ARTIFACTS.sha512`-pinned files, or `affidavit_v26_12_19_seal.toml` sealed files.

> **Scope & Honesty Notice:** This document maps observed code only. It does **not** claim `ALIVE` standing, GA readiness, `10^8`/`10^9` soak receipts, HSM custody, FIPS validation, or 12-core speedups. No runtime wiring changes were made in wave `W4` by `H039`.

---

## 1. Executive Summary (Observed Reality vs Target Architecture)

1. **Direction of coupling is strictly one-way (`tai` → `zcode-cli` as subprocess).**
   - `zcode-cli` contains **zero** imports, calls, or references to `Tai.ViableCliGovernor` across `src/`, `docs/`, and `test/`.
   - `Tai.ViableCliGovernor` ([`bin/viable_cli_governor.exs`](file:///Users/sac/tai/bin/viable_cli_governor.exs)) lists `:zcode` (`"zcode-cli"`) and `:zcode_local` (`"zcode"`) as candidate child CLIs in `cli_candidates/0` (lines 302–303).
   - `Tai.ViableCliGovernor.OperationDec25` ([`lib/tai/viable_cli_governor/operation_dec25.ex`](file:///Users/sac/tai/lib/tai/viable_cli_governor/operation_dec25.ex)) defaults `:cli_bin` to `"zcode"` (line 719) via `BoundedSleighPort`.
2. **`zcode-cli` is NOT in the governor's healthy failover order.**
   - `@healthy_failover_order` in [`viable_cli_governor.exs:38`](file:///Users/sac/tai/bin/viable_cli_governor.exs#L38) is `[:claude, :agy, :codex, :ollama]`.
   - On this host, `which zcode` resolves to `/Users/sac/.local/bin/zcode`, while `which zcode-cli` returns `zcode-cli not found`.
3. **CLI invocation contract mismatch risk.**
   - `Tai.ViableCliGovernor` invokes both `:zcode` and `:zcode_local` with `["run", "--prompt", prompt]` ([`viable_cli_governor.exs:302-303`](file:///Users/sac/tai/bin/viable_cli_governor.exs#L302-L303)).
   - `zcode-cli`'s own headless executor ([`src/adapters/zcode-executor.ts:4`](../src/adapters/zcode-executor.ts)) spawns `bin/zcode.js --cwd <workspaceDir> -p <prompt> --mode yolo --output-format stream-json --max-turns <N>`, and [`src/launcher.ts:237`](../src/launcher.ts) checks `--prompt`, `--target`, and `--print`. There is **no** verified integration test confirming that `zcode run --prompt <p>` succeeds end-to-end under `Tai.ViableCliGovernor`.
4. **No cron scheduler or VSM bitmask exists in `zcode-cli`.**
   - `grep -rni "cron" src/` returns **0 hits**.
   - `grep -rniE "bitmask|vsm|hfp2" src/ docs/ test/` returns only a test-fixture string in [`test/operation-0xdec25-cybernetics.test.ts:14803`](../test/operation-0xdec25-cybernetics.test.ts) (`"AGENT A01 (FATHER CHRISTMAS / VSM S4-S3 ARCHITECT)"`).
   - Actual 64-bit capability bitmask narrowing lives in read-only N09 `FmamOtp.Vsm` ([`/Users/sac/fmam/otp/lib/fmam_otp/vsm.ex`](file:///Users/sac/fmam/otp/lib/fmam_otp/vsm.ex)), not in `zcode-cli` and not in `Tai.ViableCliGovernor`.

---

## 2. Side-by-Side Comparison: `zcode-cli` vs `Tai.ViableCliGovernor`

| Concern | `zcode-cli` (TypeScript / Bun / Node) | `Tai.ViableCliGovernor` (Elixir / OTP) | Status |
|---|---|---|---|
| **Primary role** | Headless/TUI agent client + POWL/OCEL orchestrator (`src/powl-ocel-orchestrator.ts`) + adapter seams (`src/adapters/`) | Multi-CLI VSM coordinator (`bin/viable_cli_governor.exs`) + `OperationDec25` harness (`lib/tai/viable_cli_governor/operation_dec25.ex`) | Disjoint runtimes; subprocess seam only |
| **Authority ceiling** | Type-level `AuthorityCeiling = "OBSERVE" \| "SELECT" \| "CONSTRUCT"` (excludes `"DO"`, `src/adapters/types.ts:48`) | Typed return values; library never halts VM; stop file `/tmp/FMAM_STOP` (`viable_cli_governor.exs:28,307`) | Independent; not unified |
| **S1 execution unit** | `createZcodeAgentExecutor` spawning `bin/zcode.js -p <prompt> ...` (`src/adapters/zcode-executor.ts`) | `Tai.PortReaper.run/3` with PGID reaping; `@cli_timeout_ms 180_000`, `@gate_timeout_ms 300_000` (`viable_cli_governor.exs:34-35,1033`) | CLI flag contract unverified (`run --prompt` vs `-p`) |
| **S2 disjoint leases** | Pure static check `validateDisjointWriteScopes` (`src/powl-ocel-orchestrator.ts:206`) | Runtime ETS table `:vsm_disjoint_path_leases` (`viable_cli_governor.exs:29,929`) and `ChimneyLeaseTable` prefix-disjoint locks (`operation_dec25.ex:115`) | Complementary; no shared lock plane |
| **S3 resource bargain / WIP** | `AimdWipController` (`src/powl-ocel-orchestrator.ts:1337`) | `@max_concurrency 4`, `@max_load_1m 12.0`, `@load_bargain_ms 180_000`, `@load_poll_ms 5_000` (`viable_cli_governor.exs:30-33,1005`); `AimdSleighThrottle` (`operation_dec25.ex:39`) | Separate implementations; no cross-process budget |
| **S3\* sporadic audit** | Adapter/court seams (`src/adapters/types.ts`, `src/compliance/`) | `s3_star_sporadic_audit/3`: `@audit_rate 0.25`, `@audit_max_per_boot 3`, advisory rival CLI (`viable_cli_governor.exs:36-37,704`) | Independent |
| **S4 model / telemetry** | `Ocel2Log`, `compilePowlToWorkflowNet`, `verifyStructuralSoundness` (`src/powl-ocel-orchestrator.ts`) | `Ocel2GiftLedger` hash chain (`operation_dec25.ex:284`), `diagnose/0` read-only snapshot (`viable_cli_governor.exs:432`) | Separate schemas; no verified bridge |
| **S5 quiet-window policy** | Not implemented in `zcode-cli` | Delegated to `Tai.Planes.quiet_window_pt?/1` via `Tai.GovernorAdapter.plane_admission/2` (`lib/tai/governor_adapter.ex`, `lib/tai/planes.ex`) | `tai`-only; fixed UTC-8 DST seam applies |
| **Replay / epoch fence** | Not implemented in `zcode-cli` | `epoch_fence/3` (`viable_cli_governor.exs:214`) — active only if both `:stored_epoch` and `:lease_epoch` are supplied | Opt-in in `tai` only |
| **Bounded replan / Saga** | POWL tree/net checks (`src/powl-ocel-orchestrator.ts`) | `replan_depth/2` (`@k_max 8`, line 147) and `compensate_saga/2` (line 175) | Separate layers |
| **Cron scheduler** | **Absent** (0 hits in `src/`) | **Absent** (no cron parser/scheduler in `viable_cli_governor.exs`, `planes.ex`, or `governor_adapter.ex`) | Not implemented in either repo |
| **64-bit capability bitmask** | **Absent** (0 hits in `src/`) | **Absent** in `viable_cli_governor.exs` (uses ETS path leases + atom planes) | Lives in read-only N09 `FmamOtp.Vsm` |
| **Failover order** | Single runtime (`bin/zcode.js` / `.ts`) | `[:claude, :agy, :codex, :ollama]` (excludes `:zcode` and `:zcode_local`) | Gap documented |

---

## 3. VSM & Cron Bitmask Mapping (Honest Status Matrix)

Because neither `zcode-cli` nor `Tai.ViableCliGovernor` implements a cron bitmask engine, the table below maps **what actually exists today** across the three repos (`zcode-cli`, `tai`, and read-only N09 `fmam`) without inventing bit assignments.

| VSM Layer | Desired HFP2 Concept | `zcode-cli` Reality | `tai` (`ViableCliGovernor` / `Planes`) Reality | `fmam` (N09 Read-Only) Reality | Gap / Mapping Status |
|---|---|---|---|---|---|
| **S1 (Operations)** | Autonomous execution unit gated by capability mask | `createZcodeAgentExecutor` subprocess (`-p <prompt>`) | `execute_leased_order/3` + `Tai.PortReaper` PGID isolation | `FmamOtp.Vsm.admit/5` wraps `AshPplanActor.step/3` | **UNMAPPED** — no u64 mask passed into `zcode-cli` |
| **S2 (Coordination)** | Anti-oscillation leases & disjoint scope | Static `validateDisjointWriteScopes` | ETS `:vsm_disjoint_path_leases` & `ChimneyLeaseTable` | None in `vsm.ex` | **PARTIAL** — path-set leases only, no bitmask |
| **S3 (Control)** | Resource bargain, concurrency & timeout bounds | `AimdWipController` | Loadavg poll (`max_load_1m = 12.0`), `max_concurrency = 4`, `mem_cap_breached?` | `expires_at_ms > now_ms` liveness check | **PARTIAL** — separate mechanisms |
| **S3\* (Audit)** | Sporadic, non-gating independent audit | Separate test/court files (`test/`) | `s3_star_sporadic_audit/3` (`rate = 0.25`, `max = 3`) | Receipt `%{lease, mask_before, mask_after, step}` | **PARTIAL** — advisory in `tai`, receipt-shaped in `fmam` |
| **S4 (Intelligence)** | Model-checking, drift & structural soundness | POWL → WorkflowNet compiler & soundness check | `diagnose/0`, `check_envelope/1`, `Ocel2GiftLedger` | None in `vsm.ex` | **PARTIAL** — no cross-repo telemetry sink wired |
| **S5 (Policy)** | Sovereign stop, plane & quiet-window policy | Type-level `AuthorityCeiling` excludes `"DO"` | `/tmp/FMAM_STOP` + `Tai.Planes.quiet_window_pt?/1` (Sat/Sun PT) | Monotonic mask narrowing: `(mask &&& bnot(lease_mask) &&& @u64_max) == 0` | **UNMAPPED** — no cron bitmask; quiet window is binary weekday/weekend PT |

### 3.1 Existing Bitmask Law (Read-Only Reference — N09 `fmam`)

The only observed VSM bitmask law is [`/Users/sac/fmam/otp/lib/fmam_otp/vsm.ex`](file:///Users/sac/fmam/otp/lib/fmam_otp/vsm.ex) (`@u64_max = 0xFFFF_FFFF_FFFF_FFFF`):

- Lease shape: `%{token: binary(), expires_at_ms: integer(), mask: 0..@u64_max}`
- Narrowing invariant: `(mask &&& bnot(lease_mask) &&& @u64_max) == 0` (masks may only narrow, never widen)
- Receipt: `%{lease: token, mask_before: lease_mask, mask_after: lease_mask &&& mask, step: {state, event, next}}`
- Typed refusals (atoms, not hex codes): `:missing_lease`, `:invalid_lease`, `:lease_expired`, `:invalid_mask`, `:invalid_opts`, `:mask_widening`, `:invalid_transition`

**No bit positions (0..63) are assigned to VSM subsystems or cron schedules in `zcode-cli` or `Tai.ViableCliGovernor`.** Any future HFP2 bitmask layout must be ratified in a single canonical spec and must not be silently inferred here.

### 3.2 Existing Time / Schedule Window (`Tai.Planes`, No Cron Expression Engine)

The only observed schedule-based admission gate is [`/Users/sac/tai/lib/tai/planes.ex`](file:///Users/sac/tai/lib/tai/planes.ex):

- **Window:** Weekend quiet window (`Date.day_of_week/1 in [6, 7]`, Saturday/Sunday in fixed UTC-8).
- **Planes in `Tai.GovernorAdapter`:**
  - `[:explore, :broadcast]` → refused during quiet window as `{:refused, {:s5_explore_hold, id}}` (`0xE550`-class)
  - `[:push, :publish, :release]` → refused during quiet window as `{:refused, {:release_hold, id}}` (`0xE605`-class)
  - `:hardening`, `:routine`, or absent → `:admit` 24/7
- **Known DST seam divergence (disclosed in `planes.ex:22-43`):** Because UTC-8 is pinned year-round instead of observing PDT (UTC-7), the `07:00:00–07:59:59 UTC` hour during PDT diverges by one day on Sat (`:admit` instead of refuse) and Mon (refuse instead of `:admit`).

---

## 4. Refusal-Code Authority & ARD §4 Collision Register

**Single authority:** [`/Users/sac/sjira/rules/graphlaw/refusal_registry.toml`](file:///Users/sac/sjira/rules/graphlaw/refusal_registry.toml) (HEAD `8153d17`). Neither `zcode-cli` nor `tai` may mint colliding numeric refusal codes.

### 4.1 Explicit ARD §4 Collisions (MUST NOT Reuse Locally)

| Code | Registry Status (`sjira/rules/graphlaw/refusal_registry.toml`) | Owner / Spec | Observed Collision / Conflict |
|---|---|---|---|
| **`0xE201`** | **ABSENT / UNREGISTERED** (0 matches in `refusal_registry.toml`) | None ratified | ARD §4 collision flag — do **not** emit or mint `0xE201` locally without registry allocation. |
| **`0xE501`** | `foreign_do_not_emit` — `planlaw:0xE501` `UNGROUNDED_FACT` (lines 283–289) | `planlaw` / `planlaw-abi` | Collides with `Tai.ViableCliGovernor.OperationDec25.Refusal.alignment_violation/0` (`operation_dec25.ex:21`) and a flagged CACP claim (`refusal_registry.toml:1288-1294`). |
| **`0xE502`** | `foreign_do_not_emit` — `planlaw:0xE502` `BAD_SLICE` (lines 292–300; tombstone `moved_to = "0xE51x"`) | `planlaw` / `planlaw-abi` | Collides with `OperationDec25.Refusal.stale_or_expired_lease/0` (`operation_dec25.ex:22`). |
| **`0xE503`** | `foreign_do_not_emit` — `planlaw:0xE503` `BAD_OPCODE` (lines 303–309) | `planlaw` / `planlaw-abi` | Collides with `OperationDec25.Refusal.single_writer_conflict/0` (`operation_dec25.ex:23`). |
| **`0xE893`** | `active` — `CHRONON_FIBO_ACTUS_DRIFT` (`urn:oid:1.3.6.1.4.1.0.20.2.893`, lines 1721–1726) | `sjira` / `CHRONON-FIBO-RFC-0001` | Locked to FIBO/ACTUS business-day drift; ARD §4 reuse collides directly with an active registry code. |

### 4.2 Additional Observed Code References in `tai` Governor

| Code | Registry Entry (`refusal_registry.toml`) | `tai` Usage | Note |
|---|---|---|---|
| `0xE504`, `0xE505` | `planlaw` `foreign_do_not_emit` (lines 312–326) | `OperationDec25.Refusal` (`operation_dec25.ex:24-25`) | Same foreign-band collision pattern as `0xE501`–`0xE503`. |
| `0xE550` | `active` — `REFUSAL_SYSTEM5_EXPLORE_HOLD_VIOLATION` (`RFC-SJIRA-26.12.11 L12`, lines 697–703) | `Tai.Planes` / `Tai.GovernorAdapter` | Matches registry intent (quiet-window explore/broadcast hold). |
| `0xE605` | `foreign_do_not_emit` — `planlaw` `PROOF_BEFORE_NARRATIVE_HOLD` (lines 1493–1498) | `Tai.GovernorAdapter` docstring labels `:release_hold` as "`0xE605`-class" | Semantic mismatch with `planlaw` foreign band; `tai` returns an atom tuple, not a hex integer. |
| `0xE620` | `active` — `CORE_PROOF_HOLD_VACUITY` (`HEX-REG-RFC-0001`, lines 1486–1491) | `viable_cli_governor.exs:327-328,565-597` (`:all_runners_exhausted_0xE620`) | Semantic mismatch: vacuity hold vs runner exhaustion. |
| `0xE106` | `active` — `ERR_IFR_UNSATISFIABLE` (`RFC-ACRD-0001 §9.1`, pending move note to `0xE803`) | `compensate_saga/2` comment "`0xE106`-class" (`viable_cli_governor.exs:163`) | Comment label only; returns `{:refused, {:saga_dirty_delta, id}}`. |
| `0xE112` | `active` — `ERR_PROOF_ENVELOPE_INVALID` (`RFC-ACRD-0001 §9.1`, lines 205–213) | `replan_depth/2` comment "`0xE112`-class" (`viable_cli_governor.exs:150`) | Comment label only; returns `{:refused, {:replan_depth_exceeded, id}}`. |

---

## 5. Honest Open Gaps & Non-Claims

1. **Standing remains `PARTIAL_ALIVE` (`ga_eligible = false`).**
2. **No cron or VSM bitmask runtime** exists in `zcode-cli` or `Tai.ViableCliGovernor`.
3. **No verified subprocess invocation test** exists between `Tai.ViableCliGovernor`'s `["run", "--prompt", prompt]` and `zcode-cli`'s actual CLI surface (`bin/zcode.js`), and `zcode-cli` is absent from `$PATH` and from `@healthy_failover_order`.
4. **Refusal-code namespace drift** (`0xE201` unregistered; `0xE501`/`0xE502`/`0xE503` colliding with `planlaw` foreign band; `0xE893` locked to `CHRONON_FIBO_ACTUS_DRIFT`; `0xE605`/`0xE620` semantic drift in `tai` labels) remains open and must be resolved via `sjira/rules/graphlaw/refusal_registry.toml` before any numeric emission.
5. **No Lean proof artifact** is claimed by this document; no `sorry`/`admit`/`native_decide`/`partial def`/`unsafe`/`@[implemented_by]`/`@[extern]`/`axiom` files were created.
6. **No soak, HSM, FIPS, or multi-core scaling claims** are made.
