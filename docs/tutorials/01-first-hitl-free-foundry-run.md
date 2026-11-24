# Tutorial 1: Your First HITL-Free Foundry Run

In this tutorial you will create a small git repository with a failing check, run `zcode foundry` in `--dry-run` mode to verify the pipeline without LLM calls, and then inspect the emitted receipts and OCEL 2.0 logs.

## Prerequisites

- `bun` (`>= 1.3`) and `node` (`>= 22.19`)
- A local checkout of `zcode-cli` with `bun install && bun run build` completed

## 1. Create a Sample Repository

```bash
mkdir -p /tmp/zcode-tutorial && cd /tmp/zcode-tutorial
git init
git config user.email "tutorial@local"
git config user.name "Tutorial"
echo "broken" > state.txt
git add state.txt && git commit -m "initial broken state"
```

## 2. Define a Scoped Work Order

Create `candidates.jsonl` with a single work order scoped to `state.txt`:

```bash
cat > /tmp/zcode-tutorial/candidates.jsonl <<'EOF'
{"id":"WO-FIX-STATE","label":"Update state.txt to ok","objectType":"WorkOrder","targetFile":"state.txt","standing":"UNKNOWN"}
EOF
```

## 3. Run `zcode foundry --dry-run`

```bash
node /Users/sac/zcode-cli/bin/zcode.js foundry \
  --dry-run \
  --repo /tmp/zcode-tutorial \
  --candidates /tmp/zcode-tutorial/candidates.jsonl \
  --out-dir /tmp/zcode-tutorial-out
```

Expected output:
- Exit code `2` with `"aggregateStanding": "PARTIAL_ALIVE"` (dry-run never fabricates `ALIVE` exit `0`).
- Receipts written to `/tmp/zcode-tutorial-out/loop_receipt.json`, `ledger.jsonl`, and `ocel/cycle-1/workflow.ocel.json`.

## 4. Run `--live` with a Verification Court

```bash
node /Users/sac/zcode-cli/bin/zcode.js foundry \
  --live \
  --repo /tmp/zcode-tutorial \
  --candidates /tmp/zcode-tutorial/candidates.jsonl \
  --verify-cmd "node -e \"process.exit(require('fs').readFileSync('state.txt','utf8').trim()==='ok'?0:1)\"" \
  --max-cycles 3 \
  --max-turns 8 \
  --out-dir /tmp/zcode-tutorial-out
```

The foundry loop snapshots the workspace, runs the headless ZCode agent, verifies `state.txt === "ok"`, rolls back any refused attempt, and atomically commits on `ALIVE` (exit `0`).

## Next Steps

- Read [Finish a Codebase Without HITL](../how-to/finish-a-codebase-without-hitl.md) to scale this to real repositories.
- Consult the [CLI Reference](../reference/cli.md) for all flags and exit codes.
