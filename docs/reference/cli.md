# CLI Reference

## `zcode foundry`

HITL-free POWL v2 + OCEL 2.0 codebase-finishing driver (`src/foundry-cli.ts`).

```text
zcode foundry [--repo <path>]... [--all] [--candidates <jsonl>]
              [--verify-cmd <cmd>] [--max-cycles <N>] [--max-turns <N>]
              [--dry-run | --live] [--auto-commit | --no-auto-commit]
              [--out-dir <path>]
```

| Flag | Default | Description |
|---|---|---|
| `--repo <path>` | `cwd` | Target repository path (repeatable). |
| `--all` | `false` | Load all `*_dir` repository paths from `zcode-cli.toml`. |
| `--candidates <jsonl>` | auto-generated | Path to `candidates.jsonl` work-order frontier. |
| `--verify-cmd <cmd>` | auto-detected | Override post-transition verification command. |
| `--max-cycles <N>` | `10` (`1` in dry-run) | Maximum remediation cycles before halting. |
| `--max-turns <N>` | `12` | Maximum agent turns per transition. |
| `--dry-run` | default | Run frontier + courts + receipts without spawning live agents. |
| `--live` | `false` | Spawn live headless `bin/zcode.js` agents with transactional rollback. |
| `--auto-commit` | `true` in `--live` | Atomically commit verified `ALIVE` transitions on the current branch. |
| `--no-auto-commit` | `false` | Keep verified edits uncommitted. |
| `--out-dir <path>` | `<repo>/.sjira/foundry-out` | Directory for receipts, ledgers, logs, and OCEL 2.0 output. |

## Headless Claude Code Parity Flags

| Flag | Description |
|---|---|
| `-p`, `--prompt <text>`, `--print <text>` | Single-prompt headless execution. |
| `--mode <mode>` / `--permission-mode <mode>` | Execution mode (`yolo`, `build`, `edit`, `plan`, etc.). |
| `--dangerously-skip-permissions` | Maps to `--mode yolo`. |
| `--max-turns <N>` | Hard turn cap (`ZCODE_MAX_TURNS`). |
| `--output-format <fmt>` | Output format (`stream-json` required for `ZCODE_OCEL=1` tap). |
| `--disallowed-tools <tools...>` | Restrict tools for the run. |
| `--cwd <path>` | Working directory for the agent. |

## Other Subcommands

- `zcode compliance <subcommand>` — EU AI Act compliance CLI (`info`, `risk-register`, `annex-iv`, `assess`, `doc`, `deployer-check`, `fria-export`).
- `zcode gall` — Gall's Law work-lease lifecycle commands.
- `zcode evidence` — Evidence inspection and receipt verification.
- `zcode parts` — Runtime parts management.

## Exit Code Taxonomy

| Exit Code | Meaning | Standing |
|---|---|---|
| `0` | Verified pass / converged | `ALIVE` |
| `1` | Fail-closed refusal (court or agent failure) | `REFUSED` |
| `2` | Missing subject, blocked prerequisite, or sandbox ceiling | `BLOCKED` / `PARTIAL_ALIVE` |
| `3` | Loud skip / unverified | `UNVERIFIED` |
