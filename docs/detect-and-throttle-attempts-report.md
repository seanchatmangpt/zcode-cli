# detect-and-throttle-attempts-report

Standing: PARTIAL

Subject: zcode-cli (`/Users/sac/zcode-cli`, working tree dirty on main, HEAD 1fab4ae) and
xaas (`/Users/sac/xaas`, latest commit 1da9d4f0 per its git-history lane).
Method: 20 read-only Explore lanes (10 zcode-cli, 9 xaas, 1 cross-repo), 2026-12-02.
Nothing was executed: no tests, builds or gates were run. All claims are grep or read level.

## Verdict

- One real closed-loop detect-and-throttle system exists, built twice: AIMD (additive increase,
  multiplicative decrease) on transport-health signals. zcode-cli has it in TypeScript
  and xaas in Elixir. They share the same thresholds.
- Everything else is either reactive retry, static caps, or detection that drives no control.
- The two repos are not joined: no detection signal or capacity signal crosses between them.
- Statistical detection (SPC, Western Electric, EWMA, Kingman fed from real data) is absent
  in xaas and observe-only in zcode-cli.

## zcode-cli

### Closed loop: AIMD plus Kingman (wired)

- `src/powl-ocel-orchestrator.ts:1319` `AimdWipController` wraps `KingmanScheduler`
  (`src/compliance/kingman-scheduler.ts:132`). Constructed at `:1479`; `aimd.wip` is the
  effective WIP limit at `:1808` (forced to 1 when `workspaceDir` is set).
- Multiplicative decrease triggers: TTFT above 2x rolling median (after 3 warmup samples),
  rpm/tpm headroom below 0.05 (`kingman-scheduler.ts` `onSuccess`, reasons `ttft_spike_md`,
  `rpm_headroom_md`, `tpm_headroom_md`), and transport backpressure
  (`powl-ocel-orchestrator.ts:2099` `onTransportBackpressure`). A `saturated_hold` branch holds
  WIP when rho is 1 or more.
- Backpressure also returns tokens to the input place, applies an exponential per-transition
  cooldown (`min(30s, base*2^(n-1))`, off unless `backpressureCooldownMs` is set, `:2100-2106`)
  and emits `wip_backoff` OCEL (`:2108`).
- Design rule: task duration never triggers decrease; only transport health does.
  `src/compliance/qms-conformity.ts:55` rejects static concurrency under `[aimd]`.
- `analyzeOcelKingmanMetrics` (`kingman-scheduler.ts:393`) is the offline analyzer.

### Reactive retry (wired)

- `src/provider-backoff.ts` (commit 4a684bc, 2026-09-22): classifies HTTP 429 and Z.ai 1302,
  3 attempts, 500 ms to 4 s, 0.2 jitter, typed `ProviderCapacityRefusal`.
  Called from `src/gall-work.ts:388`. Motivation: about 1474 saturated xaas dispatch log lines.
- Executors flag 429/503/timeouts as `transportBackpressure`
  (`zcode-executor.ts:42,185,196-207`, mcp/a2a/http executors). Flag only: no sleep, retry or
  `Retry-After` handling in `src/adapters`.
- `error_max_turns` auto-resume: `zcode-executor.ts:251-275`, one continuation, no delay.
- Per-process model retry patched into the vendored runtime
  (`scripts/sync-runtime.ts:1659-1790`).
- `scripts/powl-ecosystem-workflow.ts:87` detects backpressure from child stderr with
  `/UND_ERR_CONNECT_TIMEOUT|429|503/`.

### Built but not wired

- `ConcurrencyCap` (`provider-backoff.ts:168`, default 4): no references found.
- `src/transport-telemetry.ts` (untracked, new): `classifyCongestion` and `stepAimdTransport`.
  Only caller is `scripts/bench-zai-max-usage.ts`. A third copy of the AIMD logic.
- `withWorkspaceLock` (`composite-executor.ts:41-60`): no callers found.
- Spec target `src/aimd-controller.ts` does not exist; the controller is inside the monolith.

### Detection that drives nothing

- `src/ocel-tap.ts`: records OCEL, redacts secrets and PII; no control logic. Sole importer
  is `src/io/sjira-adapter.ts`.
- Replay conformance and drift results only alter the next cycle's plan (remediation POWL or
  drift-audit POWL, `powl-ocel-orchestrator.ts:2402-2458`), never the current rate.
- No SPC, Western Electric, EWMA, token bucket or circuit breaker in `src/`, `packages/`,
  `scripts/`.

### Spec versus implementation

- `docs/sjira/v26.11.20/ard/ZCODE-CLI-SPEC-26.11.20.md` section 5 specifies
  `onCongestion`, header and `retry-after` driven control, `rate_limit_floor_md`, a promotion
  gate (AIMD beats best fixed N within 5%). `docs/sjira/v26.11.20/README.md` records
  Exploit X1-X4 at 0/4.
- No `onCongestion`, `retry-after` or `rateLimitRemaining` handling found in `src` or `lib`.
- `rate_limit_safety_floor` is only parsed (`src/compliance/pmm-incident.ts:80`).

### Git timeline

- 2026-09-22 4a684bc: provider backoff and concurrency cap (WO10); merge and receipt df9cd24,
  217d536.
- 2026-11-20 7eecebe: autonomic POWL v2 and OCEL orchestrator (first AIMD).
- 2026-11-21 cb09fdc (no MD on service-time outliers), 554a871 (OCEL wip fields), 80f4f1c
  (`ConcurrencyCap` slot-transfer fix), ef7ed39 (spec), plus large ERRC waves.
- 2026-11-22 02a9d86: v27.1.1, touches Kingman; diff not read.
- No true reverts of this work found.

### Tests

- Kingman math, scheduler WIP binding, retry budget, rollback:
  `test/compliance-transactional-kingman.test.ts` (real git repos and temp dirs, no mocks).
  Lines 185, 469, 508, 523, 554, 570. Read, not run.
- Working-tree deletions (uncommitted; HEAD still tracks them): `test/provider-backoff.test.ts`,
  `test/runtime/network-retry.test.ts`, `test/runtime/provider-business-error-retry.test.ts`,
  `test/runtime/session-model-recovery.test.ts`, three network fixtures, and the sa2a failover,
  provider-selection and provider-substitution tests. Part of a bulk prune.
- Net: 429 backoff and the gall-work backoff path currently have no test.
- Never tested: `error_max_turns` auto-resume, backpressure regex classification, lease
  timeout and stale-pid cleanup.
- The test-coverage lane was blocked by a `nocompile_guard` hook; e2e-eu-ai-act tiers and
  `compliance-cli.test.ts` were not inspected.

## xaas

### Closed loop: Ultracode wave loop (wired inside the loop)

- `lib/xaas/ultracode/wave_loop/setpoint.ex`: per-key AIMD. Severe (any 429, any timeout,
  rpm/tpm ratio below 0.10): halve `w_api`, cooldown `max(retry_after, 5000)` ms. Soft (warm
  TTFT p95 above max(2.5x base, 4000 ms), connect above 1500 ms, ratio below 0.20): minus 1.
  Additive increase after cooldown. Court throttle halves `w_court` when verifier queue is at
  least 2x verifiers. TTFT base is a hand-rolled EWMA (0.8/0.2, warm turns only).
- `wave_loop/bulk_pool.ex`: one setpoint per API key and per account court; routes by headroom
  and prefix-cache affinity.
- `wave_loop.ex`: `provider_overloaded?` (`:698`) reads the `ProviderRecovery` breaker, then a
  regex scan of telemetry NDJSON (`@overload_regex` `:29`, 10-minute window). Overload drains
  instead of dispatching (`:248`) and stops chaining (`:184-186`). `read_effective_concurrency`
  (`:496-506`) caps concurrency at `max(n - pressure, 1)`; `acquire_slot` (`:652-678`)
  returns `{:busy, ...}` at the cap.
- Whether `record_bulk_telemetry!` is fed in production is unconfirmed.

### Circuit breaker (wired)

- `lib/xaas/ultracode/provider_recovery.ex`: closed, open, half_open. Opens after 3
  breaker-class failures, 60 s base backoff doubling to 30 min, single-flight probe.
  Supervised at `application.ex:121`; fed by `dispatch.ex:263-271`; admission in
  `provider_registry.ex:187-293`; FOND policy `recovery_policy.ex` maps `provider_open` to
  `:backoff`; state logged in `wave_loop/ocel.ex:180-188`.
- Covers ultracode providers only.

### Other regulators

- `lib/xaas/sa2a/bridge.ex`: queue cap 64, replies `:bridge_queue_full` (load shedding).
- `lib/xaas/ultracode/autonomic.ex`: `rate_backoff_ms: 30_000`, `max_attempts: 3`,
  `max_concurrency: max(capacity, 1)` with caller-supplied capacity.
- `lib/xaas/sjira/rate_limit.ex`: outbound `Retry-After` first, capped exponential fallback.
- `lib/xaas/runtime/reconciler.ex`: fixed 5 s tick, no sensing.

### Static limits (not adaptive)

- Hammer (ETS, per node): auth POST 120/min/IP with 10x backstop (`router.ex:1154-1184`);
  Run `:submit` 30/min/org (`run.ex:189`); 429 mapping in `execution_fabric_controller.ex:621-665`.
- Oban queues fixed (`config/config.exs:152-171`), Ecto `pool_size` 10, Task supervisors
  without `max_children`. Nothing resizes any of them.

### Detection that drives nothing

- `ocel_ash_emitter.ex`, `ocel_forwarder.ex`, PromEx CPU plugin (emits `util: 0.0` on error):
  dashboards and ingest only.
- `lambda_alive_per_min` and `mu_court_per_min` are declared in `Setpoint` and never used.
- No Kingman, SPC, Western Electric, Cpk or queueing math in `lib/`. The `fmam_*` SPC tools
  are not called from `lib/`.
- Docs searched have no design intent, work order or standing for throttling. Not searched:
  `docs/jira`, `docs/ci`, `docs/reference`, `docs/ultracode`.
- History: autonomic and scheduler work Aug to Sep 2026 (for example bde3ea29, 541fe5ce);
  no Kingman or SPC commits.

### Tests

- Static: `test/xaas_web/l03_auth_surface_test.exs:29`,
  `test/xaas_web/execution_fabric_controller_test.exs:1343-1403`.
- Breaker and policy: `test/xaas/ultracode/provider_recovery_test.exs`,
  `recovery_policy_test.exs`.
- Backoff arithmetic: `test/xaas/sjira/atlassian_transport_test.exs:107-133`.
- Bridge shedding: `test/sa2a/family_court_w984gd_test.exs:101`.
- Only `chain_decision/3` is unit-tested for adaptive concurrency
  (`wave_loop_test.exs:625`); `Setpoint` against real load is untested.
- No test asserts a load signal lowers concurrency and then recovers, no flooder-plus-limiter
  test, no jitter or thundering-herd test, no chaos injection.

## Cross-repo linkage

Connected:

- Lease and receipt contract: zcode `gall-work.ts` claims leases over MCP `claim_next` and
  closes with a sealed receipt (`gall-work.ts:8,25-55,525-528`).
- 429/1302 signatures are duplicated by convention, not shared:
  `provider-backoff.ts:19,76-111` versus xaas `dispatch.ex:171`, `wave_loop.ex:29`,
  `provider_recovery.ex:64`.
- Field name `rate_limit_429_count` matches between `transport-telemetry.ts:9,52,63` and
  `setpoint.ex:72`.
- OCEL: zcode `ocel-tap.ts` emits to a registry that xaas
  `zcode_ocel_validator.ex` validates.

Open:

- No producer joins zcode's `rate_limit_429_count` to xaas's setpoint file; the writer was
  not traced.
- `close_candidate` carries no capacity field; xaas learns of 429 only by regex over dispatch
  output.
- `ZcodeOcelValidator` has no caller outside its own file.
- Kingman snapshot never leaves zcode; xaas sizes the fleet from 429/1302 counts only.
- zcode's bounded backoff can succeed silently, so xaas sees no pressure while the provider
  is saturated.
- The `.join.json` and the xaas-ocel2 projection have no xaas consumer found.

## Defects and gaps found

1. Workflow backpressure regex (`powl-ecosystem-workflow.ts:87`) omits 1302; bench and
   flamegraph scripts match it.
2. `Retry-After` is not consumed in zcode (`bench-zai-max-usage.ts:176` hardcodes 0).
3. No shared fleet cooldown across spawned zcode children; each retries alone.
4. `retry-aleph-v261128-swarm.sh` hardcodes 2 waves of 3 lanes with no 429 check.
5. Three AIMD copies in zcode-cli (orchestrator, `kingman-scheduler.ts`, `transport-telemetry.ts`)
   plus one in xaas: N implementations of one calculus.
6. Retry-patch anchors in `sync-runtime.ts:1696-1758` break on runtime bumps (fails loudly).

## Falsifiers and unknowns

- UNVERIFIED: that transport layer fills `ttftMs` and headroom ratios from real events in
  zcode-cli.
- UNVERIFIED: that `record_bulk_telemetry!` runs in production in xaas.
- UNVERIFIED: no gate or test was executed in this session.
- Lane disagreement resolved: the Kingman lane saw no 429 handler in `onSuccess`; the SPC lane
  found it in `onTransportBackpressure` (`powl-ocel-orchestrator.ts:2099`).
- Contradicting `git status` claim resolved: deleted tests are working-tree deletions, still
  tracked at HEAD.

## See Also

- `docs/sjira/v26.11.20/ard/ZCODE-CLI-SPEC-26.11.20.md`
- `/Users/sac/xaas/docs/sjira/v26.10.6/plans/vector5-limits-lints.md`
