/**
 * Honest standing, machine exit codes, dual-receipt egress (ledger + loop_receipt + optional DFCM / ALOOP v2).
 *
 * When `aloop` provenance is supplied (via `CycleCloseInput.aloop` or `ReceiptSinkOptions.aloop`),
 * `ReceiptSink` emits a schema-valid Chatman-5 / ALOOP v2 receipt
 * (`https://chatmangpt.com/schema/receipt/v2`) admitted by `~/.zcode/dfcm/validate_receipt.py`.
 *
 * Honesty boundary — without `aloop` provenance, `writeDfcmReceipt` emits schema
 * `zcode.dfcm.receipt/1`, a cycle-close STUB (admit:false / non_admit:true).
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

import type { ExitCode, Standing, TransitionReceipt } from "./types.ts";
import { standingFromExit, worstExitCode } from "./types.ts";
import { containsUnredactedSecretsOrPii, redactComplianceData, redactComplianceText } from "../compliance/redactor.ts";

export type AloopAuthorityCeiling = "OBSERVE" | "SELECT" | "CONSTRUCT" | "DO";

export type ChatmanBrokenTerm =
  | "mu_on_O"
  | "admission_vacuous"
  | "mu_unlawful"
  | "R_missing_identity"
  | "R_missing_authority"
  | "R_missing_consequence"
  | "R_missing_replay"
  | "R_missing_standing"
  | "R_not_fed_back";

export interface AloopReplayCommand {
  cmd: string;
  exit: number;
  cwd?: string;
  summary?: string;
  outputSha256?: string;
}

export interface AloopV2Provenance {
  workOrderId: string;
  originAuthority: {
    ceiling?: AloopAuthorityCeiling;
    grant: string;
    actor: string;
  };
  provider: {
    name: string;
    transport?: string;
    authorityCeiling?: AloopAuthorityCeiling;
    receiptProtocol?: string;
    concurrency?: string;
  };
  providerExecutionId: string;
  authority?: {
    ceiling: AloopAuthorityCeiling;
    grant: string;
    actor: string;
    lease?: {
      id: string;
      epoch: string;
      expiry?: string;
      ceiling?: AloopAuthorityCeiling;
    };
  };
  subject?: string;
  repo?: string;
  baseSha?: string;
  commits?: string[];
  filesChanged?: string[];
  remoteEffects?: string[];
  replayCommands?: AloopReplayCommand[];
  durableLocation?: string;
  brokenTerm?: ChatmanBrokenTerm;
  providerExt?: Record<string, unknown>;
}

export interface ReceiptSinkOptions {
  ledgerPath: string;
  outDir: string;
  /** Optional path to DFCM receipt schema / sink (~/.zcode/dfcm/...). */
  dfcmReceiptPath?: string;
  /** Optional ALOOP v2 provenance; when present, `dfcmReceiptPath` emits Chatman-5 / ALOOP v2. */
  aloop?: AloopV2Provenance;
  enforceTwinParity?: boolean;
  twinParitySelfTestCmd?: string[];
  cwd?: string;
}

export interface CycleCloseInput {
  cycleId: string;
  startedAt: string;
  /** Optional deterministic finish timestamp; defaults to `startedAt` for byte-identical replay. */
  finishedAt?: string;
  receipts: TransitionReceipt[];
  twinParity?: Record<string, string>;
  /** Optional ALOOP v2 provenance; overrides `ReceiptSinkOptions.aloop` for this cycle. */
  aloop?: AloopV2Provenance;
  /** Missing live secrets / AS-01 seals → BLOCKED, never ALIVE. */
  blocked?: boolean;
  sandbox?: boolean;
  unverified?: boolean;
}

export interface CycleCloseResult {
  aggregateStanding: Standing;
  exitCode: ExitCode;
  loopReceiptPath: string;
  ledgerPath: string;
  dfcmPath?: string;
}

export class ReceiptSink {
  readonly name = "receipt-sink";
  constructor(private readonly opts: ReceiptSinkOptions) {}

  /**
   * Anti-fake-ALIVE: compose court exit codes + sandbox/seal flags into honest standing.
   */
  resolveStanding(
    courtExit: ExitCode,
    flags: { sandbox?: boolean; unverified?: boolean; blocked?: boolean } = {}
  ): Standing {
    return standingFromExit(courtExit, flags);
  }

  closeCycle(input: CycleCloseInput): CycleCloseResult {
    if (this.opts.enforceTwinParity) {
      const cmd = this.opts.twinParitySelfTestCmd;
      // Opt-in fail-closed: missing twin cmd must not silently skip parity.
      if (!cmd?.length) {
        input = {
          ...input,
          unverified: true,
          twinParity: { ...(input.twinParity ?? {}), hands_free: "FAILED" }
        };
      } else {
        const r = spawnSync(cmd[0]!, cmd.slice(1), {
          cwd: this.opts.cwd,
          encoding: "utf8",
          env: process.env
        });
        if (r.status !== 0) {
          input = {
            ...input,
            unverified: true,
            twinParity: { ...(input.twinParity ?? {}), hands_free: "FAILED" }
          };
        } else {
          input = {
            ...input,
            twinParity: { ...(input.twinParity ?? {}), hands_free: "self-test-ok" }
          };
        }
      }
    }

    const standings = flagAdjustedStandings(input);

    const aggregate = aggregateStanding(standings);
    const exitCode = exitCodeForStanding(aggregate);

    const finishedAt = input.finishedAt ?? input.startedAt;
    // Ingest redaction parity with cycleId/workOrderId/outcome: startedAt/
    // finishedAt are caller free text. A lawful ISO timestamp carries no
    // secret shape and passes byte-identical; a credential-shaped one is
    // scrubbed before any egress surface persists it (Suite 10e, 2026-12-11).
    const startedAtSafe = redactIngestText(input.startedAt);
    const finishedAtSafe = redactIngestText(finishedAt);

    const ledgerLines = input.receipts.map((r, i) => ({
      ts: finishedAtSafe,
      cycleId: redactIngestText(input.cycleId),
      workOrderId: redactIngestText(r.workOrderId),
      outcome: redactIngestText(r.outcome),
      standing: standings[i],
      sha256Receipt: r.sha256Receipt,
      // Credential-redacted at ingest (ocel-tap house pattern); secrets in
      // producer details (http body slices, error messages) must not hit disk.
      // Non-string detail (untyped caller) is redacted by value, never persisted raw.
      detail:
        typeof r.detail === "string"
          ? redactComplianceText(r.detail, { redactPii: false })
          : r.detail === undefined
            ? undefined
            : redactComplianceData(r.detail, { redactPii: false }),
      baseSha: r.baseSha,
      ocelSha256: r.ocelSha256
    }));
    // Fail-closed egress gate (parity with the DFCM/ALOOP writers below): ingest
    // redaction is the primary defense; the gate refuses to persist BEFORE any
    // ledger byte is written if credential-shaped material survived it.
    if (containsUnredactedSecretsOrPii(JSON.stringify(ledgerLines), { redactPii: false })) {
      throw new Error(
        "R_missing_consequence: unredacted secret-shaped material in cycle-close ledger rows; refusing to persist"
      );
    }
    const loopReceiptPath = join(this.opts.outDir, "loop_receipt.json");
    // Egress parity with the ledger lines above: caller-supplied free text
    // (cycleId, workOrderId, outcome, startedAt/finishedAt) is credential-
    // redacted at ingest — a secret scrubbed from ledger.jsonl must not
    // persist raw in loop_receipt.json.
    const loopReceipt = {
      schema: "zcode.sjira.loop_receipt/1",
      cycleId: redactIngestText(input.cycleId),
      startedAt: startedAtSafe,
      finishedAt: finishedAtSafe,
      // Egress parity with cycleId/workOrderId/outcome above: caller-supplied
      // twinParity free text is credential-redacted before persisting, so a
      // secret scrubbed from ledger.jsonl cannot persist raw here either.
      twinParity: redactIngestRecord(input.twinParity),
      outcomes: input.receipts.map((r, i) => ({
        workOrderId: redactIngestText(r.workOrderId),
        outcome: redactIngestText(r.outcome),
        standing: standings[i],
        sha256Receipt: r.sha256Receipt
      })),
      aggregateStanding: aggregate,
      exitCode
    };
    // Gate ordering law (A09 audit 2026-12-11, scope corrected 2026-12-12): the
    // LEDGER and LOOP_RECEIPT gates both run BEFORE the first persisted byte of
    // their own surfaces. The loop gate previously ran after the ledger append,
    // so a credential-shaped field that passed the ledger scan but failed this
    // one persisted half the cycle under a "refusing to persist" claim (partial
    // egress). Ingest redaction removes the known trigger; this ordering is the
    // permanent guard for future asymmetry. Scope note (witnessed probe
    // 2026-12-12): the DFCM/ALOOP writers gate themselves before their OWN first
    // byte, but are invoked after the ledger/loop writes — a credential-shaped
    // CONFIG path (ledgerPath/dfcmReceiptPath, not caller data) can leave a clean
    // ledger persisted when the DFCM gate refuses. That is each-surface-gates-
    // itself by design: the persisted rows passed their own gate; the refusal
    // never claims the whole cycle was unpersisted.
    if (containsUnredactedSecretsOrPii(JSON.stringify(loopReceipt), { redactPii: false })) {
      throw new Error(
        "R_missing_consequence: unredacted secret-shaped material in loop_receipt; refusing to persist"
      );
    }
    mkdirSync(dirname(this.opts.ledgerPath), { recursive: true });
    for (const line of ledgerLines) {
      appendFileSync(this.opts.ledgerPath, `${JSON.stringify(line)}\n`);
    }
    // No husk law (A09 audit 2026-12-16): outDir is created only after BOTH
    // egress gates pass, so a loop-gate refusal leaves the same zero-footprint
    // state the ledger gate already guarantees (Suite 10g F2: "outDir never
    // even created"). Uniform ordering: all gates -> all mkdir/writes.
    mkdirSync(this.opts.outDir, { recursive: true });
    writeFileSync(loopReceiptPath, `${JSON.stringify(loopReceipt, null, 2)}\n`);

    let dfcmPath: string | undefined;
    if (this.opts.dfcmReceiptPath) {
      const aloop = input.aloop ?? this.opts.aloop;
      dfcmPath = aloop
        ? this.writeAloopV2Receipt(input, aggregate, exitCode, aloop)
        : this.writeDfcmReceipt(input, aggregate, exitCode, standings);
    }

    return {
      aggregateStanding: aggregate,
      exitCode,
      loopReceiptPath,
      ledgerPath: this.opts.ledgerPath,
      dfcmPath
    };
  }

  /**
   * Fail-closed cycle-close stub (`zcode.dfcm.receipt/1`).
   * Populates consequence and replay.commands from transition receipts and
   * fails closed if git HEAD cannot be resolved (R_missing_identity).
   * Still emits admit:false / non_admit:true — not Chatman-5 / ALOOP v2.
   * Honesty parity: the body aggregate standing and exit code are derived from
   * the flag-adjusted transition standings, never taken from caller arguments —
   * the stub cannot claim a higher standing than its own recorded evidence.
   */
  writeDfcmReceipt(
    input: CycleCloseInput,
    _standing: Standing,
    _exitCode: ExitCode,
    adjustedStandings?: readonly Standing[]
  ): string {
    const path = this.opts.dfcmReceiptPath;
    // Typed-refusal parity with writeAloopV2Receipt: an unconfigured sink must
    // refuse R_missing_consequence, not die on dirname(undefined) with an
    // untyped TypeError (A09 audit 2026-12-12; fail-closed either way, but the
    // refusal vocabulary is part of the receipt contract).
    if (!path) {
      throw new Error("R_missing_consequence: dfcmReceiptPath must be configured");
    }
    const cwd = this.opts.cwd ?? process.cwd();
    const head = gitHead(cwd);
    if (!head) {
      throw new Error(
        `R_missing_identity: failed to resolve 40-char git HEAD in ${cwd}; refusing to emit DFCM receipt with UNKNOWN subject_sha`
      );
    }
    const loopReceiptPath = join(this.opts.outDir, "loop_receipt.json");
    // Honesty parity (falsifier F1, 2026-12-09): derive the stub aggregate from
    // the flag-adjusted standings instead of trusting caller arguments — a
    // direct call asserting ALIVE over REFUSED/BLOCKED transitions must not
    // persist a higher standing than its own recorded evidence. A caller-supplied
    // adjustedStandings array is merged per index so it can only LOWER a
    // transition's standing, never raise it above the flag-adjusted evidence
    // (ties keep the derived value; closeCycle passes exactly the derived array,
    // so the closeCycle path stays byte-identical).
    const derivedStandings = flagAdjustedStandings(input);
    // Per-index merge uses the file's own aggregate precedence law
    // (aggregateStanding: REFUSED/TIMED_OUT > UNKNOWN > BLOCKED > PARTIAL_ALIVE
    // > UNVERIFIED > UNSUPPORTED > ALIVE), not the numeric exit-code order the
    // two disagree on (REFUSED=1 < BLOCKED=2): a caller-adjusted REFUSED over
    // derived BLOCKED must win by dominance, while a caller-adjusted ALIVE over
    // any derived evidence must never — aggregateStanding is monotone (UNKNOWN
    // dominates every structured standing except REFUSED/TIMED_OUT; A09 audit
    // 2026-12-17), so the caller can only worsen.
    const effectiveStandings = adjustedStandings
      ? derivedStandings.map((derived, i) =>
          aggregateStanding([adjustedStandings[i] ?? derived, derived])
        )
      : derivedStandings;
    const honestStanding = aggregateStanding(effectiveStandings);
    const honestExitCode = exitCodeForStanding(honestStanding);
    // Ingest redaction parity with closeCycle's ledger/loop_receipt writers:
    // caller free text (cycleId, workOrderId, outcome) is redacted here, never
    // persisted raw; the egress gate below stays as defense-in-depth.
    const consequence = {
      ledger_path: this.opts.ledgerPath,
      loop_receipt_path: loopReceiptPath,
      transition_count: input.receipts.length,
      outcomes: input.receipts.map((r, i) => ({
        work_order_id: redactIngestText(r.workOrderId),
        outcome: redactIngestText(r.outcome),
        // Flag parity with closeCycle's ledger/loop_receipt rows: the stub must
        // never show a transition ALIVE that the ledger recorded BLOCKED/PARTIAL_ALIVE/
        // UNVERIFIED under cycle-close flags (honesty parity, not raw caller claim).
        standing: effectiveStandings[i] ?? r.standing,
        sha256_receipt: r.sha256Receipt,
        ...(r.baseSha ? { base_sha: r.baseSha } : {}),
        ...(r.ocelSha256 ? { ocel_sha256: r.ocelSha256 } : {}),
        // Ingest redaction parity with work_order_id/outcome above: court-supplied
        // digest KEYS are caller free text and are structurally redacted, so a
        // secret-shaped key is scrubbed at ingest instead of killing cycle-close
        // at the egress gate below (which stays as defense-in-depth). 64-hex
        // digest VALUES carry no secret shape and pass through byte-identical.
        ...(r.artifactDigests
          ? { artifact_digests: redactComplianceData(r.artifactDigests, { redactPii: false }) }
          : {})
      }))
    };
    const replayCommands: string[] = [`git -C ${cwd} rev-parse --verify ${head}`];
    const seenBaseShas = new Set<string>();
    // Honesty parity: replay comments cite the flag-adjusted standings derived
    // above, never raw caller claims — no replay line may read ALIVE where the
    // ledger recorded BLOCKED/PARTIAL_ALIVE/UNVERIFIED under cycle-close flags.
    for (let i = 0; i < input.receipts.length; i++) {
      const r = input.receipts[i]!;
      if (r.baseSha && /^[0-9a-f]{40}$/i.test(r.baseSha) && !seenBaseShas.has(r.baseSha)) {
        seenBaseShas.add(r.baseSha);
        replayCommands.push(`git -C ${cwd} rev-parse --verify ${r.baseSha}`);
      }
      // Line-safety (sanitizeReplayLineText): caller free text must not open a
      // second line inside this one replay element. EVERY interpolated slot is
      // sanitized: standing (the no-flags path passes caller-typed r.standing
      // through flagAdjustedStandings verbatim) and sha256Receipt (digests are
      // copied verbatim, never ingest-scrubbed — the Suite 10h F1 field class)
      // closed the same newline-injection class as workOrderId/outcome (A09
      // audit 2026-12-18, witnessed red Suite 10j). sanitizeReplayLineText is
      // identity on lawful Standing literals and 64-hex digests, so lawful
      // receipts stay byte-identical.
      replayCommands.push(
        `# transition ${sanitizeReplayLineText(redactIngestText(r.workOrderId))} outcome=${sanitizeReplayLineText(redactIngestText(r.outcome))} standing=${sanitizeReplayLineText(effectiveStandings[i] ?? r.standing)} sha256=${sanitizeReplayLineText(r.sha256Receipt)}`
      );
    }
    const body = {
      schema: "zcode.dfcm.receipt/1",
      admit: false,
      non_admit: true,
      non_admit_reason:
        "cycle-close stub: missing ALOOP work_order_id/origin_authority/provider/provider_execution_id; not admitted by dfcm validate_receipt",
      subject_sha: head,
      cycle_id: redactIngestText(input.cycleId),
      standing: honestStanding,
      exit_code: honestExitCode,
      authority: "NONE",
      external_do_count: 0,
      consequence,
      replay: {
        cwd,
        subject_sha: head,
        commands: replayCommands
      },
      sha256: ""
    };
    body.sha256 = createHash("sha256")
      .update(JSON.stringify({ ...body, sha256: undefined }))
      .digest("hex");
    // Fail-closed egress gate (Art. 50 house pattern): caller-supplied free text
    // (workOrderId, replay comments) must not persist credential-shaped material.
    if (containsUnredactedSecretsOrPii(JSON.stringify(body), { redactPii: false })) {
      throw new Error(
        "R_missing_consequence: unredacted secret-shaped material in DFCM stub receipt; refusing to persist"
      );
    }
    // No-husk law (A09 audit 2026-12-17, witnessed Suite 10h F1): the DFCM
    // surface directory is created only AFTER the egress gate passes, so a
    // gate refusal leaves the same zero-footprint state as an R_missing_identity
    // refusal — parity with writeAloopV2Receipt (gate -> mkdir -> write) and
    // closeCycle's outDir ordering (2026-12-16). mkdir before the gate left a
    // directory husk under a "refusing to persist" claim.
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
    return path;
  }

  /**
   * Production Chatman-5 / ALOOP v2 receipt writer (`https://chatmangpt.com/schema/receipt/v2`).
   * Deterministic (no wall-clock injection), fail-closed on missing git HEAD or non-zero replay
   * exit under ALIVE standing, and admitted by `~/.zcode/dfcm/validate_receipt.py`.
   */
  writeAloopV2Receipt(
    input: CycleCloseInput,
    _standing: Standing,
    _exitCode: ExitCode,
    aloopOverride?: AloopV2Provenance
  ): string {
    const aloop = aloopOverride ?? input.aloop ?? this.opts.aloop;
    if (!aloop) {
      throw new Error(
        "R_missing_authority: ALOOP v2 provenance is required to emit a Chatman-5 / ALOOP v2 receipt"
      );
    }
    // Honesty parity (falsifier F2, 2026-12-10): the emitted standing derives
    // from the cycle's own flag-adjusted transition evidence via the shared
    // aggregate law — never from the caller argument. A direct call asserting
    // ALIVE over REFUSED/BLOCKED transitions (or over zero receipts) must not
    // persist a Chatman-5 receipt above its own recorded evidence. closeCycle
    // passes exactly this aggregate, so the closeCycle path stays byte-identical.
    const derivedStanding = aggregateStanding(flagAdjustedStandings(input));
    const path = this.opts.dfcmReceiptPath;
    if (!path) {
      throw new Error("R_missing_consequence: dfcmReceiptPath must be configured");
    }
    const cwd = aloop.repo ?? this.opts.cwd ?? process.cwd();
    const head = gitHead(cwd);
    if (!head) {
      throw new Error(
        `R_missing_identity: failed to resolve 40-char git HEAD in ${cwd}; refusing to emit ALOOP v2 receipt`
      );
    }
    const firstValidBaseSha = input.receipts.find(
      (r) => r.baseSha && /^[0-9a-f]{40}$/i.test(r.baseSha)
    )?.baseSha;
    const baseSha =
      aloop.baseSha && /^[0-9a-f]{40}$/i.test(aloop.baseSha)
        ? aloop.baseSha
        : firstValidBaseSha ?? head;

    const commands: Array<{
      cmd: string;
      exit: number;
      cwd: string;
      summary?: string;
      output_sha256?: string;
    }> = [];

    if (aloop.replayCommands && aloop.replayCommands.length > 0) {
      // Caller-supplied rows are recorded as the caller's DECLARED replay
      // surface — their exit values are asserted, never executed here.
      // Line-safety (sanitizeReplayLineText; A09 audit 2026-12-18, witnessed
      // probe /tmp/a09-probe-1218f.ts): every caller-declared string slot is
      // sanitized because a CR/LF/control char inside cmd / summary /
      // output_sha256 opens a second, executable-looking line inside the ONE
      // replay element — the exact Suite 10j class the stub's `# transition`
      // comments closed, unclosed here until this guard. The sink never
      // executes these rows, but a replay consumer that runs the commands
      // array element-per-line would. Sanitize is identity on lawful
      // single-line values (cmds, prose summaries, 64-hex digests), so the
      // declared surface stays byte-identical for lawful callers. cwd is left
      // as-is: it is spawn metadata, not a shell-interpreted line (same path
      // surface law as identity.repo), and the egress gate below still owns
      // secret shapes. Sanitize WITHOUT ingest redaction (deliberate
      // asymmetry, pinned Suite 10h F1: declared replay rows are evidence —
      // scrubbing a cmd would forge the declaration; the gate refuses
      // credential shapes instead).
      for (const c of aloop.replayCommands) {
        commands.push({
          cmd: sanitizeReplayLineText(c.cmd),
          exit: c.exit,
          cwd: c.cwd ?? cwd,
          ...(c.summary !== undefined ? { summary: sanitizeReplayLineText(c.summary) } : {}),
          ...(c.outputSha256 !== undefined
            ? { output_sha256: sanitizeReplayLineText(c.outputSha256) }
            : {})
        });
      }
    }
    // Observed, never asserted — ALWAYS, not only when replayCommands are
    // absent (A09 audit 2026-12-14): the 2026-12-10 fix executed synthesized
    // subject-existence checks only on the synthesized branch, so a caller
    // asserting exit=0 over a dangling base_sha / moved HEAD could still stand
    // ALIVE with zero executed verification (admission_vacuous, the exact
    // class that fix closed). The sink now executes its own `^{object}`
    // object-existence checks on every ALOOP v2 receipt and folds the REAL
    // exits into hasNonZeroReplay; caller rows stay as declared documentation.
    // `^{object}` forces object-existence checking (bare rev-parse --verify
    // accepts any well-formed 40-hex, even unresolved ones).
    const synthesized: Array<{ sha: string }> = [{ sha: head }];
    if (baseSha !== head) synthesized.push({ sha: baseSha });
    for (const c of synthesized) {
      const r = spawnSync("git", ["rev-parse", "--verify", `${c.sha}^{object}`], {
        cwd,
        encoding: "utf8"
      });
      commands.push({
        cmd: `git rev-parse --verify ${c.sha}^{object}`,
        exit: r.status ?? 1,
        cwd
      });
    }

    const hasNonZeroReplay = commands.some((c) => c.exit !== 0);
    const standingObj = toAloopStanding(
      derivedStanding,
      head,
      commands,
      hasNonZeroReplay,
      aloop.brokenTerm
    );

    const authorityCeiling: AloopAuthorityCeiling =
      aloop.authority?.ceiling ?? aloop.originAuthority.ceiling ?? "CONSTRUCT";

    const providerObj: Record<string, unknown> = {
      name: aloop.provider.name,
      ...(aloop.provider.transport ? { transport: aloop.provider.transport } : {}),
      ...(aloop.provider.authorityCeiling
        ? { authority_ceiling: aloop.provider.authorityCeiling }
        : {}),
      receipt_protocol:
        aloop.provider.receiptProtocol ?? "https://chatmangpt.com/schema/receipt/v2",
      ...(aloop.provider.concurrency ? { concurrency: aloop.provider.concurrency } : {})
    };

    const receipt: Record<string, unknown> = {
      work_order_id: aloop.workOrderId,
      origin_authority: {
        ...(aloop.originAuthority.ceiling ? { ceiling: aloop.originAuthority.ceiling } : {}),
        grant: aloop.originAuthority.grant,
        actor: aloop.originAuthority.actor
      },
      provider: providerObj,
      provider_execution_id: aloop.providerExecutionId,
      identity: {
        subject: aloop.subject ?? aloop.workOrderId,
        repo: cwd,
        subject_sha: head,
        base_sha: baseSha
      },
      authority: {
        ceiling: authorityCeiling,
        grant: aloop.authority?.grant ?? aloop.originAuthority.grant,
        actor: aloop.authority?.actor ?? aloop.originAuthority.actor,
        ...(aloop.authority?.lease ? { lease: aloop.authority.lease } : {})
      },
      consequence: {
        commits: aloop.commits ?? [head],
        files_changed: aloop.filesChanged ?? [],
        remote_effects: aloop.remoteEffects ?? []
      },
      replay: {
        commands,
        durable_location: aloop.durableLocation ?? path
      },
      standing: standingObj
    };

    if (aloop.providerExt) {
      const extNs = sanitizeProviderExtNamespace(aloop.provider.name);
      receipt[extNs] = aloop.providerExt;
    }

    // Fail-closed egress gate (Art. 50 house pattern): caller-supplied free text
    // (cmd, summary, grant, actor, providerExt) must not persist credential-shaped
    // material. Secrets-only scan (redactPii:false) so lawful home-dir repo paths
    // in identity.repo are not refused.
    if (containsUnredactedSecretsOrPii(JSON.stringify(receipt), { redactPii: false })) {
      throw new Error(
        "R_missing_consequence: unredacted secret-shaped material in ALOOP v2 receipt; refusing to persist"
      );
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
    return path;
  }
}

/**
 * Egress redaction parity with the DFCM/ALOOP receipt gates: caller-supplied
 * free text (cycleId, workOrderId, outcome) is credential-redacted at ingest,
 * never persisted raw. Non-string values (untyped caller) are redacted
 * structurally — parity with `detail` handling in closeCycle — so an object
 * smuggled into a string-typed field cannot persist its raw content.
 */
function redactIngestText(v: unknown, opts?: { redactPii?: boolean }): unknown {
  if (typeof v === "string") {
    return redactComplianceText(v, { redactPii: opts?.redactPii ?? false });
  }
  if (v === null || v === undefined) return v;
  return redactComplianceData(v, { redactPii: opts?.redactPii ?? false });
}

/** Egress redaction parity for caller-supplied string records (twinParity).
 * Redacts the whole record structurally (sensitive-key wipe + shape patterns),
 * never field-by-field: a bare secret value has no secret shape without its key. */
function redactIngestRecord(
  v: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!v) return v;
  return redactComplianceData(v, { redactPii: false });
}

/** Line-safety for caller free text embedded into synthesized REPLAY COMMAND
 * LINES (the stub's `# transition` comment): strip CR/LF/control chars so an
 * embedded newline cannot open a second, executable-looking line inside the
 * one replay element. RECORDED FAILED EDGE (A09 audit 2026-12-18, witnessed
 * probe /tmp/a09-probe-1218.ts): `workOrderId: "WO-1\ngit push --force
 * origin main #"` shipped a live second line inside `replay.commands` — the
 * `#` prefix guards only the first line, and secret redaction + the egress
 * gate both pass it (no secret shape; faithful-replay / R_missing_replay
 * class). Sibling slots closed same audit (witnessed red Suite 10j): the
 * standing and sha256Receipt slots interpolated raw — digests reach the stub
 * verbatim (never ingest-scrubbed) and the no-flags standing path passes
 * caller input through verbatim. Parity with disclosure.ts sanitizeTrailerToken. Runs AFTER ingest
 * redaction on purpose: the redactor's line-anchored patterns need the
 * original line structure to match, and cross-line scheme matches already
 * fired before the collapse; collapsing first would push line-start secrets
 * off their anchor. Lawful ids (no control chars) pass byte-identical. */
function sanitizeReplayLineText(v: unknown): string {
  return String(v)
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, " ")
    .trim();
}

function sanitizeProviderExtNamespace(providerName: string): string {
  const clean = providerName
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "");
  return `provider_ext.${clean || "provider"}`;
}

/**
 * Single flag-adjustment law shared by every cycle-close egress surface
 * (ledger rows, loop_receipt outcomes, DFCM stub consequence, ALOOP v2
 * standing): `blocked` / `sandbox` / `unverified` downgrade caller-claimed
 * standings identically, so no egress surface can show a transition ALIVE
 * that another recorded as BLOCKED / PARTIAL_ALIVE / UNVERIFIED — and (A09
 * audit 2026-12-18) no flag can LIFT recorded evidence: REFUSED / TIMED_OUT /
 * UNKNOWN are worse than BLOCKED by the shared aggregate law and keep their
 * recorded standing under `blocked` (a court refusal erased to BLOCKED would
 * claim exit 2 over exit-1 evidence — the Suite 10i upgrade class, flag
 * variant). Scope: this maps RECORDED per-transition evidence; types.ts
 * standingFromExit keeps its own documented law for bare court exit codes.
 */
function flagAdjustedStandings(input: CycleCloseInput): Standing[] {
  return input.receipts.map((r) => {
    // RECORDED FAILED EDGE (A09 audit 2026-12-18, witnessed red Suite 10l):
    // the blanket `blocked` map upgraded evidence already worse than BLOCKED —
    // REFUSED/TIMED_OUT (exit 1) became BLOCKED (exit 2) and no-evidence
    // UNKNOWN was labeled BLOCKED on every cycle-close surface. Honest law:
    // blocked forces success-claiming standings down to BLOCKED, never lifts
    // refusals / no-evidence (the Suite 10d F2-C dominance twin proves the
    // direction: a court REFUSED wins over derived BLOCKED, so the flag must
    // not destroy one before the aggregate sees it).
    if (input.blocked) {
      return r.standing === "REFUSED" || r.standing === "TIMED_OUT" || r.standing === "UNKNOWN"
        ? r.standing
        : ("BLOCKED" as Standing);
    }
    if (input.sandbox && r.standing === "ALIVE") return "PARTIAL_ALIVE";
    if (input.unverified && r.standing === "ALIVE") return "UNVERIFIED";
    return r.standing;
  });
}

function toAloopStanding(
  standing: Standing,
  head: string,
  commands: ReadonlyArray<{ cmd: string; exit: number }>,
  hasNonZeroReplay: boolean,
  explicitBrokenTerm?: ChatmanBrokenTerm
): { value: string; derived_from: string; broken_term?: ChatmanBrokenTerm } {
  const cmdList = commands.map((c) => `${c.cmd} (exit=${c.exit})`).join("; ");
  const derivedFrom = `${cmdList} at ${head}`;

  // Anti-vacuity: never emit ALIVE when any replay command exited non-zero.
  if (standing === "ALIVE" && hasNonZeroReplay) {
    return {
      value: "REFUSED(nonzero_replay_exit)",
      derived_from: derivedFrom,
      broken_term: explicitBrokenTerm ?? "admission_vacuous"
    };
  }
  if (standing === "ALIVE") {
    return { value: "ALIVE", derived_from: derivedFrom };
  }
  if (standing === "PARTIAL_ALIVE") {
    return { value: "PARTIAL_ALIVE", derived_from: derivedFrom };
  }
  if (standing === "UNSUPPORTED") {
    return { value: "UNSUPPORTED", derived_from: derivedFrom };
  }
  if (standing === "BLOCKED") {
    return {
      value: "BLOCKED",
      derived_from: derivedFrom,
      broken_term: explicitBrokenTerm ?? "R_missing_authority"
    };
  }
  if (standing === "REFUSED") {
    return {
      value: "REFUSED(cycle_refused)",
      derived_from: derivedFrom,
      broken_term: explicitBrokenTerm ?? "admission_vacuous"
    };
  }
  if (standing === "TIMED_OUT") {
    return {
      value: "REFUSED(timed_out)",
      derived_from: derivedFrom,
      broken_term: explicitBrokenTerm ?? "R_missing_replay"
    };
  }
  // UNKNOWN or UNVERIFIED -> UNKNOWN
  return { value: "UNKNOWN", derived_from: derivedFrom };
}

/** Machine-readable NON-ADMIT gate for cycle-close DFCM stubs. */
export function isDfcmStubNonAdmit(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const r = body as Record<string, unknown>;
  return (
    r.schema === "zcode.dfcm.receipt/1" &&
    r.admit === false &&
    r.non_admit === true
  );
}

export function aggregateStanding(standings: readonly Standing[]): Standing {
  if (standings.length === 0) return "UNKNOWN";
  if (standings.some((s) => s === "REFUSED" || s === "TIMED_OUT")) {
    return standings.find((s) => s === "REFUSED" || s === "TIMED_OUT")!;
  }
  // UNKNOWN dominates every structured standing except an observed typed refusal:
  // one transition with no evidence means the aggregate cannot claim BLOCKED /
  // PARTIAL_ALIVE / UNVERIFIED / UNSUPPORTED / ALIVE over it. RECORDED FAILED EDGE
  // (A09 audit 2026-12-17, witnessed probe /tmp/a09-probe-1217.ts P2/P2b): without
  // this clause, aggregateStanding([UNSUPPORTED, UNKNOWN]) returned UNSUPPORTED
  // (exit 3) and the DFCM stub's per-index caller-merge — documented below as
  // "the caller can only worsen" — RAISED UNKNOWN-only evidence to UNSUPPORTED,
  // emitting a better standing than the recorded evidence (exit 2 -> 3).
  if (standings.some((s) => s === "UNKNOWN")) return "UNKNOWN";
  if (standings.some((s) => s === "BLOCKED")) return "BLOCKED";
  if (standings.some((s) => s === "PARTIAL_ALIVE")) return "PARTIAL_ALIVE";
  if (standings.some((s) => s === "UNVERIFIED")) return "UNVERIFIED";
  if (standings.some((s) => s === "UNSUPPORTED")) return "UNSUPPORTED";
  if (standings.every((s) => s === "ALIVE")) return "ALIVE";
  return "UNKNOWN";
}

export function exitCodeForStanding(s: Standing): ExitCode {
  if (s === "ALIVE") return 0;
  if (s === "REFUSED" || s === "TIMED_OUT") return 1;
  if (s === "BLOCKED") return 2;
  if (s === "UNVERIFIED" || s === "PARTIAL_ALIVE") return 2;
  if (s === "UNSUPPORTED") return 3;
  return 2;
}

function gitHead(cwd: string): string | null {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  if (r.status !== 0) return null;
  const sha = (r.stdout || "").trim();
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

/** Anti-vacuity: flip a known PASS court to REFUSED when mutation injected. */
export function antiVacuityExpectFail(actual: ExitCode): boolean {
  return actual === 1;
}

export function composeCourtExits(exits: ExitCode[]): ExitCode {
  return worstExitCode(exits);
}

export function loadLoopReceipt(path: string): unknown {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}
