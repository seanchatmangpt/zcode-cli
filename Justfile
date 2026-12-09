set shell := ["bash", "-euo", "pipefail", "-c"]

default: constitution-gates

build-launcher:
    python3 scripts/p999_build_court.py gate --budget-ms 5000 --label build-launcher -- bun run build:launcher

fast-loop test="test/ocel-redaction.test.ts":
    python3 scripts/p999_build_court.py gate --budget-ms 5000 --label fast-loop -- bash -euo pipefail -c 'bun run build:launcher && bun test "$1"' _ {{test}}

frozen-gate:
    python3 scripts/p999_build_court.py gate --budget-ms 5000 --label frozen-gate -- bash -euo pipefail -c 'bun run ocel:verify && bun test test/ocel-redaction.test.ts test/p999-iteration-court.test.ts'

ocel-drift-check:
    python3 scripts/p999_build_court.py gate --budget-ms 5000 --label ocel-drift-check -- bun scripts/gen-ocel.ts --check

p999-smoke:
    python3 scripts/p999_build_court.py smoke --budget-ms 5000

p999-court samples="1000" lanes="8":
    python3 scripts/p999_build_court.py court --samples {{samples}} --lanes {{lanes}} --budget-ms 5000 --sandbox-root /tmp/sub5s-court/zcode-cli/cow-lanes --receipt docs/p999-iteration-receipt.toml

constitution-gates: build-launcher frozen-gate ocel-drift-check p999-smoke
