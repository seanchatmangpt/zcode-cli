# How to Enable Compliance & OCEL 2.0 Audit Trails

`zcode-cli` includes a built-in EU AI Act compliance CLI (`zcode compliance`) and credential-redacted OCEL 2.0 telemetry.

## 1. Inspect Active Compliance Profile & Capabilities

```bash
node /Users/sac/zcode-cli/bin/zcode.js compliance info
```

## 2. Generate Risk Register, Annex IV, and Assessment Artifacts

Supported `zcode compliance` subcommands:
- `info` — inspect active compliance profile and config
- `risk-register` — emit AIRO risk register
- `annex-iv` — generate Annex IV technical documentation
- `assess` — run compliance conformance assessment
- `doc` — generate compliance documentation bundle
- `deployer-check` — verify deployer obligations
- `fria-export` — export Fundamental Rights Impact Assessment

```bash
node /Users/sac/zcode-cli/bin/zcode.js compliance risk-register
node /Users/sac/zcode-cli/bin/zcode.js compliance assess
```

## 3. Enable OCEL 2.0 Capture on Headless Runs

Always pass both `ZCODE_OCEL=1` and `--output-format stream-json`:

```bash
ZCODE_OCEL=1 node /Users/sac/zcode-cli/bin/zcode.js \
  --cwd /path/to/repo \
  -p "Verify schema compliance" \
  --output-format stream-json \
  --mode yolo
```

## See Also

- [Instructions for Use (EU AI Act)](../INSTRUCTIONS_FOR_USE.md)
- [Receipts & OCEL 2.0 Schema](../reference/receipts-and-ocel-schema.md)
