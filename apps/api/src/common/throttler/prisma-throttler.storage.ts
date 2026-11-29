import { ExecutionContext, Injectable } from "@nestjs/common";
import { ThrottlerGuard, ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
import { PrismaService } from "../../prisma/prisma.service";

/**
 * Shared Postgres-backed rate-limiter storage using RateLimitBucket rows so limits
 * hold across restarts and horizontally scaled API instances.
 */
@Injectable()
export class PrismaThrottlerStorage implements ThrottlerStorage {
  private readonly fallback = new Map<string, { count: number; resetAt: number; blockedUntil: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const nowMs = Date.now();
    const bucketKey = `${throttlerName}:${key}`;
    const ttlMs = Math.max(1000, ttl);
    const nextResetAt = new Date(nowMs + ttlMs);
    const effectiveBlockMs = Math.max(ttlMs, blockDuration || 0);

    if (!this.prisma?.isConnected || typeof (this.prisma as any).$queryRaw !== "function") {
      return this.incrementMemory(bucketKey, nowMs, ttlMs, limit, effectiveBlockMs);
    }

    const rows = await (this.prisma as any).$queryRaw<
      Array<{ count: number; resetAt: Date; blockedUntil: Date | null }>
    >`
      INSERT INTO "RateLimitBucket" ("key", "count", "resetAt", "blockedUntil", "updatedAt")
      VALUES (${bucketKey}, 1, ${nextResetAt}, NULL, NOW())
      ON CONFLICT ("key") DO UPDATE
        SET
          "count" = CASE
            WHEN "RateLimitBucket"."resetAt" <= NOW() THEN 1
            ELSE "RateLimitBucket"."count" + 1
          END,
          "resetAt" = CASE
            WHEN "RateLimitBucket"."resetAt" <= NOW() THEN ${nextResetAt}
            ELSE "RateLimitBucket"."resetAt"
          END,
          "blockedUntil" = CASE
            WHEN "RateLimitBucket"."resetAt" <= NOW() THEN NULL
            ELSE "RateLimitBucket"."blockedUntil"
          END,
          "updatedAt" = NOW()
      RETURNING "count", "resetAt", "blockedUntil"
    `;

    const row = rows?.[0];
    const totalHits = Number(row?.count ?? 1);
    const resetAtMs = row?.resetAt ? new Date(row.resetAt).getTime() : nextResetAt.getTime();
    let blockedUntilMs = row?.blockedUntil ? new Date(row.blockedUntil).getTime() : 0;

    if (totalHits > limit && blockedUntilMs <= nowMs) {
      blockedUntilMs = Math.max(resetAtMs, nowMs + effectiveBlockMs);
      if (typeof (this.prisma as any).$executeRaw === "function") {
        await (this.prisma as any).$executeRaw`
          UPDATE "RateLimitBucket"
          SET "blockedUntil" = ${new Date(blockedUntilMs)}, "updatedAt" = NOW()
          WHERE "key" = ${bucketKey}
        `;
      }
    }

    const timeToExpire = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    const isBlocked = totalHits > limit || blockedUntilMs > nowMs;
    const timeToBlockExpire = isBlocked
      ? Math.max(1, Math.ceil((Math.max(resetAtMs, blockedUntilMs) - nowMs) / 1000))
      : 0;

    return {
      totalHits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire,
    };
  }

  private incrementMemory(
    bucketKey: string,
    nowMs: number,
    ttlMs: number,
    limit: number,
    effectiveBlockMs: number,
  ): ThrottlerStorageRecord {
    const existing = this.fallback.get(bucketKey);
    if (!existing || existing.resetAt <= nowMs) {
      const next = { count: 1, resetAt: nowMs + ttlMs, blockedUntil: 0 };
      this.fallback.set(bucketKey, next);
      return {
        totalHits: 1,
        timeToExpire: Math.ceil(ttlMs / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }

    existing.count += 1;
    if (existing.count > limit && existing.blockedUntil <= nowMs) {
      existing.blockedUntil = Math.max(existing.resetAt, nowMs + effectiveBlockMs);
    }

    if (this.fallback.size > 5000) {
      for (const [k, v] of this.fallback.entries()) {
        if (v.resetAt <= nowMs && v.blockedUntil <= nowMs) {
          this.fallback.delete(k);
        }
      }
    }

    const isBlocked = existing.count > limit || existing.blockedUntil > nowMs;
    return {
      totalHits: existing.count,
      timeToExpire: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      isBlocked,
      timeToBlockExpire: isBlocked
        ? Math.max(1, Math.ceil((Math.max(existing.resetAt, existing.blockedUntil) - nowMs) / 1000))
        : 0,
    };
  }
}

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const baseIp = await super.getTracker(req);
    const userId = req?.user?.id || req?.user?.sub;
    return userId ? `${baseIp}:user:${userId}` : `${baseIp}:anon`;
  }

  protected generateKey(context: ExecutionContext, suffix: string, name: string): string {
    return `${context.getClass().name}:${context.getHandler().name}:${name}:${suffix}`;
  }
}
