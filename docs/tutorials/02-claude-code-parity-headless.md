# Tutorial 2: Headless Claude Code CLI Parity

`zcode-cli` accepts Claude Code-compatible headless flags so existing automation scripts can run Z.AI agents without interactive prompts.

## 1. Single-Prompt Headless Run

```bash
node /Users/sac/zcode-cli/bin/zcode.js \
  --cwd /path/to/repo \
  -p "Run the unit tests and summarize any failures." \
  --mode yolo \
  --max-turns 8
```

## 2. Capture Structured OCEL 2.0 Telemetry

Set `ZCODE_OCEL=1` and pass `--output-format stream-json` to stream structured events through the credential-redacted OCEL tap:

```bash
ZCODE_OCEL=1 node /Users/sac/zcode-cli/bin/zcode.js \
  --cwd /path/to/repo \
  -p "Fix the lint warning in src/index.ts." \
  --mode yolo \
  --output-format stream-json \
  --max-turns 10
```

## 3. Restrict Tools Per Run

Use `--disallowed-tools` when running read-only audits:

```bash
node /Users/sac/zcode-cli/bin/zcode.js \
  --cwd /path/to/repo \
  -p "Audit src/ for hardcoded secrets." \
  --disallowed-tools Write Edit Bash \
  --max-turns 6
```

## Next Steps

- See [CLI Reference](../reference/cli.md) for all supported parity flags.
- See [Enable Compliance & OCEL Audit](../how-to/enable-compliance-and-ocel-audit.md) for regulated deployments.
