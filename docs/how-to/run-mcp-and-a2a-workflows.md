# How to Run Non-Coding MCP, A2A, HTTP & Hybrid Workflows

`zcode run` executes any POWL v2 workflow over pluggable executors (`mcp`, `a2a`, `http`, `cmd`, `zcode`) with sound Workflow-Net Token-Based Replay, Kingman/AIMD backpressure, and IEEE OCEL 2.0 receipts — no coding agent required.

## 1. Define a Workflow JSON

```json
{
  "id": "ops-pipeline",
  "powl": {
    "kind": "partial_order",
    "id": "ops-pipeline",
    "children": [
      { "kind": "activity", "id": "scan", "label": "Run local scan", "objectType": "Artifact" },
      { "kind": "activity", "id": "enrich", "label": "Call MCP tool", "objectType": "Artifact" },
      { "kind": "activity", "id": "delegate", "label": "Delegate to A2A peer", "objectType": "Artifact" },
      { "kind": "activity", "id": "notify", "label": "Post webhook", "objectType": "Artifact" }
    ],
    "order": [
      ["scan", "enrich"],
      ["enrich", "delegate"],
      ["delegate", "notify"]
    ]
  },
  "executors": {
    "scan": { "kind": "cmd", "command": ["node", "-e", "console.log('clean')"] },
    "enrich": { "kind": "mcp", "url": "http://127.0.0.1:8080/mcp", "tool": "lookup_account" },
    "delegate": { "kind": "a2a", "url": "http://127.0.0.1:4000", "verifyAgentCard": true, "message": "Classify risk" },
    "notify": { "kind": "http", "url": "https://hooks.example.com/ops", "method": "POST", "body": { "status": "ok" } }
  }
}
```

## 2. Dry-Run Soundness Check

```bash
node /Users/sac/zcode-cli/bin/zcode.js run workflow.json --dry-run
```

## 3. Execute Live

```bash
node /Users/sac/zcode-cli/bin/zcode.js run workflow.json --live --out-dir /tmp/ops-out
```

Exits `0` (`ALIVE`) when `fitness === 1.0 && soundTermination === true`, writing `run_receipt.json` and `ocel/workflow.ocel.json`.
