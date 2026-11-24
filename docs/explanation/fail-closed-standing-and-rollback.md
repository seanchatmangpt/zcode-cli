# Fail-Closed Standing & Transactional Rollback

In autonomous software engineering, a false positive (`ALIVE` claimed on broken or unverified code) is strictly worse than a refusal.

`zcode-cli` enforces three invariants to make false `ALIVE` structurally impossible:

1. **Honest Standing Taxonomy:** Dry-run and sandbox executions are capped at `PARTIAL_ALIVE` (exit `2`), never `ALIVE` (exit `0`). Only a live transition that passes every registered post-transition court earns `ALIVE`.
2. **Transactional Snapshot & Rollback:** Before each live transition executes, `captureWorkspaceSnapshot()` records the exact workspace state. If the agent fails or any court (`RepoVerifierCourtAdapter`, `IgniterSyncCourtAdapter`, `MarketplaceCourtAdapter`) refuses, the workspace is rolled back to the pre-transition snapshot so broken edits never leak into the canonical checkout.
3. **Bounded Remediation (`SignatureRetryLimiter`):** Failure diagnostics are normalized (stripping timestamps, line/col offsets, and PIDs) and counted. If the same failure signature repeats beyond the retry cap, the loop halts with `REFUSED` instead of burning tokens forever.
