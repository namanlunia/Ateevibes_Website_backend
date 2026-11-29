import { Logger } from "@nestjs/common";

const logger = new Logger("DeadlockRetry");

/**
 * Retries Prisma serialization/deadlock errors (P2034 or PostgreSQL 40001/40P01)
 * with short exponential backoff + jitter.
 */
export async function runWithDeadlockRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (err: any) {
      const pgCode = err?.meta?.code || err?.code;
      const isRetryable = pgCode === "P2034" || pgCode === "40001" || pgCode === "40P01";
      if (!isRetryable || attempt >= maxAttempts) {
        throw err;
      }
      const delayMs = 25 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 20);
      logger.warn(`Transient transaction contention (${pgCode}), retrying attempt ${attempt + 1}/${maxAttempts}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
