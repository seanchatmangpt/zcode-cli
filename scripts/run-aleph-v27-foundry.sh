#!/usr/bin/env bash
set -euo pipefail

ZCODE_ROOT="/Users/sac/zcode-cli"
XAAS_ROOT="/Users/sac/xaas"
OUT_DIR="${1:-$ZCODE_ROOT/out/aleph-v27-build}"
WORKFLOW="${2:-$ZCODE_ROOT/workflows/aleph-v27-implement.json}"

mkdir -p "$OUT_DIR"

echo "=== [1/3] Running zcode POWL v2 autonomous implementation workflow ==="
node "$ZCODE_ROOT/bin/zcode.js" run "$WORKFLOW" --out-dir "$OUT_DIR"

OCEL_LEGACY="$OUT_DIR/ocel/workflow.ocel.json"
OCEL_V2="$OUT_DIR/ocel/workflow.xaas-ocel2.json"

echo "=== [2/3] Projecting OCEL trace to strict IEEE / XaaS OCEL 2.0 ==="
node "$ZCODE_ROOT/scripts/project-xaas-ocel2.mjs" "$OCEL_LEGACY" "$OCEL_V2"

echo "=== [3/3] Validating OCEL 2.0 trace via ~/xaas Xaas.Ultracode.Ocel.Validator ==="
PATH="$HOME/.asdf/shims:$PATH" elixir -r "$XAAS_ROOT/lib/xaas/ultracode/ocel/validator.ex" -e '
  [path] = System.argv()
  case Xaas.Ultracode.Ocel.Validator.validate_file(path) do
    {:ok, report} ->
      IO.puts("XAAS_OCEL_VALID #{path}: events=#{report["event_count"]} objects=#{report["object_count"]}")
    {:error, violations} ->
      Enum.each(violations, fn v -> IO.puts(:stderr, "#{v.path}: #{v.reason}") end)
      System.halt(1)
  end
' -- "$OCEL_V2"
