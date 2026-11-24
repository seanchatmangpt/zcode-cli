# How to Finish a Codebase Without HITL

This guide shows how to drive a real repository (or fleet of repositories) to verified `ALIVE` completion with `zcode foundry --live`.

## 1. Scope Your Work Orders (`candidates.jsonl`)

Avoid running a single catch-all work order against a whole repository's test suite — any unrelated or environment-dependent test failure will refuse the transition and roll back all edits.

Instead, provide a `candidates.jsonl` where each line scopes a single work order with `id`, `label`, `targetFile`, and optional `dependsOn`:

```json
{"id":"WO-101","label":"Fix parser edge case","objectType":"WorkOrder","targetFile":"lib/parser.ex","standing":"UNKNOWN"}
{"id":"WO-102","label":"Add regression test for parser","objectType":"WorkOrder","targetFile":"test/parser_test.exs","dependsOn":["WO-101"],"standing":"UNKNOWN"}
```

## 2. Run `zcode foundry --live` on One Repository

```bash
node /Users/sac/zcode-cli/bin/zcode.js foundry \
  --live \
  --repo /Users/sac/ggen_igniter \
  --candidates /path/to/candidates.jsonl \
  --verify-cmd "mix test test/parser_test.exs" \
  --max-cycles 5 \
  --max-turns 16
```

- Verified `ALIVE` transitions are auto-committed on the current branch (`--no-auto-commit` disables this).
- Refused transitions are rolled back to the pre-transition snapshot, and failure diagnostics are fed into the next remediation cycle.

## 3. Run Across All Configured Repositories (`--all`)

Configure repository paths in `zcode-cli.toml` (`*_dir = "/abs/path"`), then run:

```bash
node /Users/sac/zcode-cli/bin/zcode.js foundry --live --all --max-cycles 5 --max-turns 16
```

## 4. Verify Receipts

Check `loop_receipt.json` in `--out-dir` (default `<repo>/.sjira/foundry-out/loop_receipt.json`):
- `aggregateStanding === "ALIVE"` and `exitCode === 0` confirms convergence.
- `ocel/cycle-N/workflow.ocel.json` contains the full OCEL 2.0 event log.
