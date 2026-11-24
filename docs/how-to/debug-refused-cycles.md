# How to Debug Refused and Rolled-Back Cycles

When `zcode foundry` exits with code `1` (`REFUSED`) or `2` (`BLOCKED` / `PARTIAL_ALIVE`), inspect the artifacts in `--out-dir` in this order:

## 1. Check `loop_receipt.json`

```bash
cat <out-dir>/loop_receipt.json
```

Look at `outcomes[]` to identify which `workOrderId` was `REFUSED` or `BLOCKED` and whether `retryBudgetExhausted` tripped.

## 2. Inspect Per-Transition Agent Logs

Each transition writes its full `stream-json` output to `<out-dir>/logs/<workOrderId>.log`:

```bash
tail -n 40 <out-dir>/logs/*.log
```

Common signatures:
- `Error: Reached maximum number of turns (N)` — raise `--max-turns` or split the work order into smaller `targetFile` slices.
- `repo-verifier failed (...)` — the post-transition build/test command failed; the workspace was rolled back to its pre-transition snapshot.
- `RETRY_BUDGET_EXHAUSTED` — `SignatureRetryLimiter` halted repeated identical failures to prevent an infinite loop.

## 3. Inspect OCEL 2.0 Replay Conformance

```bash
cat <out-dir>/ocel/cycle-1/replay-conformance.json
```

Check `fitness` (`< 1.0` indicates a refused or uncompleted transition) and `soundTermination`.

## 4. Confirm Workspace Cleanliness

Transactional rollback restores tracked and untracked changes on refusal:

```bash
git -C <repo> status -sb
```
