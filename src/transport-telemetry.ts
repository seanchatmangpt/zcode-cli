export interface TransportTelemetry {
  provider: string;
  model_requests: number;
  /** 1-based turn index within the session; Turn 1 cold prefill is excluded from SOFT_TTFT_KNEE. */
  turn_index?: number;
  ttft_ms_p50: number;
  ttft_ms_p95: number;
  connect_ms_max: number;
  rate_limit_429_count: number;
  timeout_count: number;
  retry_after_ms_max: number;
  rpm_remaining_ratio: number | null;
  tpm_remaining_ratio: number | null;
  tokens_consumed: number;
  /** Recorded strictly for OCEL 2.0 / Learn, NEVER for congestion backoff. */
  turn_duration_ms: number;
  /** Empirical ceiling latched by live backpressure, or null when unbounded. */
  local_aimd_suggestion: number | null;
}

export type CongestionState = "CLEAR" | "SOFT" | "SEVERE";

export interface AimdTransportState {
  /** null = unbounded (launch full disjoint frontier); number = empirical ceiling latched on live pressure. */
  wApi: number | null;
  ttftBaseMs: number;
  cooldownUntilMs: number;
}

export function initialAimdTransportState(): AimdTransportState {
  return {
    wApi: null,
    ttftBaseMs: 800,
    cooldownUntilMs: 0,
  };
}

export function effectiveWipLimit(state: AimdTransportState, disjointWorktrees: number): number {
  const demand = Math.max(1, disjointWorktrees);
  if (state.wApi === null || !Number.isFinite(state.wApi)) {
    return demand;
  }
  return Math.max(1, Math.min(state.wApi, demand));
}

export function classifyCongestion(
  telemetry: Pick<
    TransportTelemetry,
    | "turn_index"
    | "ttft_ms_p95"
    | "connect_ms_max"
    | "rate_limit_429_count"
    | "timeout_count"
    | "rpm_remaining_ratio"
    | "tpm_remaining_ratio"
  >,
  ttftBaseMs: number
): CongestionState {
  const ratioBelow = (r: number | null, thresh: number): boolean =>
    typeof r === "number" && Number.isFinite(r) && r < thresh;

  if (
    telemetry.rate_limit_429_count > 0 ||
    telemetry.timeout_count > 0 ||
    ratioBelow(telemetry.rpm_remaining_ratio, 0.1) ||
    ratioBelow(telemetry.tpm_remaining_ratio, 0.1)
  ) {
    return "SEVERE";
  }

  const warmCacheTurn = (telemetry.turn_index ?? 1) >= 2;
  const warmTtftKnee = warmCacheTurn && telemetry.ttft_ms_p95 > Math.max(2.5 * ttftBaseMs, 4_000);

  if (
    warmTtftKnee ||
    telemetry.connect_ms_max > 1_500 ||
    ratioBelow(telemetry.rpm_remaining_ratio, 0.2) ||
    ratioBelow(telemetry.tpm_remaining_ratio, 0.2)
  ) {
    return "SOFT";
  }

  return "CLEAR";
}

export function stepAimdTransport(
  state: AimdTransportState,
  telemetry: TransportTelemetry,
  observedInFlight: number,
  nowMs: number
): { state: AimdTransportState; congestion: CongestionState } {
  const warmCacheTurn = (telemetry.turn_index ?? 1) >= 2;
  const nextTtftBase = warmCacheTurn
    ? 0.8 * state.ttftBaseMs + 0.2 * telemetry.ttft_ms_p50
    : state.ttftBaseMs;
  const congestion = classifyCongestion(telemetry, nextTtftBase);

  const currentWip = state.wApi ?? Math.max(1, observedInFlight);
  let nextWApi: number | null = state.wApi;
  let nextCooldown = state.cooldownUntilMs;

  if (congestion === "SEVERE") {
    const retryMs = Math.max(telemetry.retry_after_ms_max || 0, 5_000);
    nextWApi = Math.max(1, Math.floor(currentWip * 0.5));
    nextCooldown = nowMs + retryMs;
  } else if (congestion === "SOFT") {
    nextWApi = Math.max(1, currentWip - 1);
  } else if (state.wApi !== null && nowMs >= state.cooldownUntilMs) {
    nextWApi = state.wApi + 1;
  }

  return {
    congestion,
    state: {
      wApi: nextWApi,
      ttftBaseMs: nextTtftBase,
      cooldownUntilMs: nextCooldown,
    },
  };
}
