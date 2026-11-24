# Process Intelligence & POWL v2

Ad-hoc agent scripts (`--concurrency 20` over flat task lists) fail in three predictable ways:
1. **Unsound execution** — downstream tasks fire before upstream contracts exist, or keep burning tokens after a foundational failure.
2. **Static concurrency** — ignores Little's Law ($L = \lambda W$), oscillating between idle capacity and API saturation (`429` / connect timeouts).
3. **Zero process telemetry** — without structured event logs, the orchestrator cannot measure service times, detect bottlenecks, or synthesize remediation work.

`zcode-cli` replaces ad-hoc scripts with a formal process-mining loop:

- **POWL v2 AST** (`Activity`, `Tau`, `Xor`, `Loop`, `PartialOrder(V, ≺)`) is validated for irreflexivity, asymmetry, and acyclicity before execution.
- **Sound Workflow-Net compilation** guarantees freedom from deadlocks and livelocks by construction.
- **Token-Based Replay** computes Van der Aalst fitness $f = \frac{1}{2}(1 - m/c) + \frac{1}{2}(1 - r/p)$ and halts fail-closed on unenabled or refused transitions.
- **Kingman/AIMD WIP control** starts at `WIP = 1`, probes upward on clean completions, and halves WIP on transport backpressure — returning the token to its input place (`m = 0`) without burning a logic retry.
- **IEEE OCEL 2.0 telemetry** links every event to workflows and artifacts (`E2O` / `O2O`), feeding `deriveFollowUpPowl()` to synthesize targeted remediation cycles.
