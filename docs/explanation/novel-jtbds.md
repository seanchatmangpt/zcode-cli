# Novel Non-Coding Use Cases & JTBDs

`zcode-cli` is not just a coding-agent launcher. Because its core (`src/powl-ocel-orchestrator.ts`) is a domain-agnostic **POWL v2 + Workflow-Net + Kingman/AIMD + OCEL 2.0** engine and `zcode run` supports pluggable `mcp`, `a2a`, `http`, `cmd`, and `zcode` executors, it unlocks six non-coding Jobs-To-Be-Done that ad-hoc agent loops and static webhook runners cannot satisfy:

| # | JTBD | Runnable Template |
|---|---|---|
| 1 | **Continuous Due Diligence & Vendor Security Airlock** — parallel `trivy`/`gitleaks` + MCP SBOM + A2A risk synthesis into one receipted OCEL 2.0 dossier | `examples/workflows/01-vendor-security-airlock.json` |
| 2 | **Self-Healing Incident Response Under Backpressure** — `429`/`503` halves WIP via Kingman/AIMD (`m = 0`); `SignatureRetryLimiter` prevents remediation thrash | `examples/workflows/02-incident-response-aimd.json` |
| 3 | **Progressive LLM Retirement (Zero-COGS Migration)** — mine `workflow.ocel.json` and swap stable `a2a` nodes to deterministic `mcp`/`http`/`cmd` while proving `fitness === 1.0` | `examples/workflows/03-llm-retirement-pipeline.json` |
| 4 | **Regulated EU AI Act / SOC2 / HIPAA Evidence Factory** — every MCP tool call & A2A delegation emits PII-redacted OCEL 2.0 logs + SHA-256 receipts | `examples/workflows/04-regulated-evidence-factory.json` |
| 5 | **Cross-Org Sovereign Agent Supply Chain** — `/.well-known/agent.json` discovery + `fallbackUrls` failover across external vendor A2A agents | `examples/workflows/05-sovereign-a2a-supply-chain.json` |
| 6 | **Autonomous RevOps / Lead-to-Cash Airlock** — CRM MCP ingest → HTTP enrich → A2A SOW draft → deterministic margin court → CRM publish only on `ALIVE` | `examples/workflows/06-revops-lead-to-cash.json` |

## Running Any Template

```bash
# Validate POWL soundness & dry-run replay
node /Users/sac/zcode-cli/bin/zcode.js run examples/workflows/01-vendor-security-airlock.json --dry-run

# Execute live once endpoints/MCP servers are configured
node /Users/sac/zcode-cli/bin/zcode.js run examples/workflows/01-vendor-security-airlock.json --live
```
