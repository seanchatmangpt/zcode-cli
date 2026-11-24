# How to Enable Compliance & OCEL 2.0 Audit Trails

`zcode-cli` includes a built-in EU AI Act compliance CLI (`zcode compliance`) and credential-redacted OCEL 2.0 telemetry.

## 1. Initialize Compliance Configuration

```bash
node /Users/sac/zcode-cli/bin/zcode.js compliance init
```

## 2. Run Discovery & Alignment Checks

```bash
node /Users/sac/zcode-cli/bin/zcode.js compliance discover
node /Users/sac/zcode-cli/bin/zcode.js compliance align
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
