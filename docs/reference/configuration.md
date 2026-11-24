# Configuration & Environment Reference

## `zcode-cli.toml`

Workspace substrate paths are declared under `[paths]`:

```toml
[paths]
castle_dir = "/Users/sac/castle"
wasm4pm_dir = "/Users/sac/wasm4pm"
wasm4pm_compat_dir = "/Users/sac/wasm4pm-compat"
```

`zcode foundry --all` reads every `*_dir = "<path>"` entry that exists on disk.

## Environment Variables

| Variable | Effect |
|---|---|
| `ZCODE_OCEL=1` | Enables the credential-redacted OCEL 2.0 tap (requires `--output-format stream-json`). |
| `ZCODE_MAX_TURNS` | Overrides maximum agent turns per invocation. |
| `GGEN_BIN` | Path to `ggen` binary for hands-free `sjira frontier` ingestion. |
| `SJIRA_CANDIDATES` | Default path to `candidates.jsonl`. |
| `SJIRA_LEDGER` | Default path to `ledger.jsonl`. |
| `SJIRA_OUT_DIR` | Default output directory for foundry receipts. |

## See Also

- [Full Configuration Guide](../CONFIGURATION.md)
- [Provider Configuration](../PROVIDER_CONFIG.md)
