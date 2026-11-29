import { Logger, ServiceUnavailableException } from "@nestjs/common";

export interface ResilientFetchOptions extends RequestInit {
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
}

interface CircuitState {
  status: "closed" | "open" | "half-open";
  failures: number;
  openedAt: number;
}

const FAILURE_THRESHOLD = 5;
const COOLDOWN_MS = 30_000;
const circuits = new Map<string, CircuitState>();
const logger = new Logger("ResilientFetch");

export function resetCircuitBreakersForTests(): void {
  circuits.clear();
}

export function getCircuitState(serviceKey: string): CircuitState {
  return circuits.get(serviceKey) ?? { status: "closed", failures: 0, openedAt: 0 };
}

function recordSuccess(serviceKey: string): void {
  circuits.set(serviceKey, { status: "closed", failures: 0, openedAt: 0 });
}

function recordFailure(serviceKey: string): void {
  const prev = getCircuitState(serviceKey);
  if (prev.status === "half-open") {
    circuits.set(serviceKey, { status: "open", failures: FAILURE_THRESHOLD, openedAt: Date.now() });
    logger.warn(`Circuit breaker [${serviceKey}] re-opened after half-open probe failure.`);
    return;
  }
  const failures = prev.failures + 1;
  if (failures >= FAILURE_THRESHOLD) {
    circuits.set(serviceKey, { status: "open", failures, openedAt: Date.now() });
    logger.warn(`Circuit breaker [${serviceKey}] opened after ${failures} consecutive failures.`);
  } else {
    circuits.set(serviceKey, { status: "closed", failures, openedAt: 0 });
  }
}

function assertCircuitReady(serviceKey: string): void {
  const state = getCircuitState(serviceKey);
  if (state.status !== "open") return;
  if (Date.now() - state.openedAt >= COOLDOWN_MS) {
    circuits.set(serviceKey, { ...state, status: "half-open" });
    return;
  }
  throw new ServiceUnavailableException(
    `Upstream service '${serviceKey}' temporarily unavailable (circuit open).`,
  );
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function computeBackoffMs(attempt: number, baseDelayMs: number): number {
  const exp = baseDelayMs * Math.pow(2, attempt - 1);
  const jitter = Math.floor(Math.random() * Math.max(10, Math.round(exp * 0.25)));
  return exp + jitter;
}

/**
 * Bounded upstream HTTP caller with per-attempt timeout, exponential backoff retries on
 * network/5xx/429 (never 4xx), and an in-process circuit breaker.
 */
export async function resilientFetch(
  serviceKey: string,
  url: string,
  options: ResilientFetchOptions = {},
): Promise<Response> {
  const { timeoutMs = 5000, maxAttempts = 3, baseDelayMs = 150, ...fetchInit } = options;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    assertCircuitReady(serviceKey);

    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = fetchInit.signal
        ? AbortSignal.any([fetchInit.signal, timeoutSignal])
        : timeoutSignal;

      const response = await fetch(url, { ...fetchInit, signal });

      if (isRetryableStatus(response.status)) {
        recordFailure(serviceKey);
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, computeBackoffMs(attempt, baseDelayMs)));
          continue;
        }
        return response;
      }

      // 2xx / 3xx / non-429 4xx mean upstream is reachable
      recordSuccess(serviceKey);
      return response;
    } catch (err) {
      lastError = err;
      recordFailure(serviceKey);
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, computeBackoffMs(attempt, baseDelayMs)));
        continue;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Upstream HTTP request failed");
}
