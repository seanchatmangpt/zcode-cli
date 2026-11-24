# Gall's Law Adapter Spine

> "A complex system that works is invariably found to have evolved from a simple system that worked." — John Gall (1975)

`zcode-cli` keeps its core orchestrator (`src/powl-ocel-orchestrator.ts`) completely domain-agnostic: it knows only `PowlNode`, `WorkflowNet`, `Transition`, and `ExecutionOutcome`.

All ecosystem-specific rules live behind two small interfaces in `src/adapters/types.ts`:
- **`WorkOrderSourceAdapter`** — ingests a frontier into a `PowlNode` and records transition receipts (`SjiraWorkOrderSource`).
- **`TransitionCourtAdapter`** — validates pre-transition write scope and post-transition truth (`RepoVerifierCourtAdapter`, `IgniterSyncCourtAdapter`, `MarketplaceCourtAdapter`, `CastlePublishCourtAdapter`).

`runFoundryLoop` (`src/adapters/foundry-loop.ts`) composes these adapters around the core orchestrator without coupling the engine to Elixir, Rust, TypeScript, or any specific forge.
