# Receipts & OCEL 2.0 Schema Reference

Every `zcode foundry` run emits machine-verifiable receipts under `--out-dir`:

## `loop_receipt.json` (`zcode.sjira.loop_receipt/1`)

```json
{
  "schema": "zcode.sjira.loop_receipt/1",
  "cycleId": "foundry-1795541217746",
  "startedAt": "2026-11-24T17:26:57.746Z",
  "finishedAt": "2026-11-24T17:26:57.746Z",
  "twinParity": { "gall_spine": "foundry-loop-v1" },
  "outcomes": [
    {
      "workOrderId": "WO-101",
      "outcome": "ALIVE",
      "standing": "ALIVE",
      "sha256Receipt": "<64-hex>"
    }
  ],
  "aggregateStanding": "ALIVE",
  "exitCode": 0
}
```

## `ledger.jsonl` & `sink-ledger.jsonl`

Append-only JSONL recording each transition outcome with `ts`, `cycleId`, `workOrderId`, `outcome`, `standing`, `sha256Receipt`, `ocelSha256`, and optional `baseSha`.

## `ocel/cycle-N/`

| File | Contents |
|---|---|
| `powl-tree.json` | Serialized POWL v2 AST for the cycle. |
| `workflow.ocel.json` | IEEE OCEL 2.0 log (`eventTypes`, `objectTypes`, `events`, `objects`, E2O & O2O relationships). |
| `replay-conformance.json` | Van der Aalst token-based replay metrics (`fitness`, `missing`, `remaining`, `consumed`, `produced`, `soundTermination`). |

## Standing Vocabulary

| Standing | Meaning |
|---|---|
| `ALIVE` | Verified execution passed all courts on the exact subject. |
| `PARTIAL_ALIVE` | Sandbox / dry-run ceiling — never promoted to `ALIVE`. |
| `REFUSED` | Court or executor failed closed; workspace rolled back. |
| `BLOCKED` | Missing prerequisite, credential, or external dependency. |
| `UNVERIFIED` | Execution skipped or unverified. |
| `UNKNOWN` | Not yet observed or admitted. |
