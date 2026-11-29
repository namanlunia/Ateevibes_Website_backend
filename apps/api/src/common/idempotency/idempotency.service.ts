import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from "@nestjs/common";
import * as crypto from "crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { isDevFallbackFlagEnabled } from "../mock-mode";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`)
    .join(",")}}`;
}

export interface IdempotencyExecuteParams<T> {
  key?: string;
  route: string;
  principal?: string | null;
  body: unknown;
  statusCode?: number;
  handler: () => Promise<T>;
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly memoryStore = new Map<
    string,
    { requestHash: string; responseBody: unknown; expiresAt: number }
  >();

  constructor(private readonly prisma: PrismaService) {}

  computeRequestHash(route: string, body: unknown, principal: string): string {
    const canonical = `${principal}|${route}|${canonicalJsonStringify(body ?? {})}`;
    return crypto.createHash("sha256").update(canonical).digest("hex");
  }

  async execute<T>(params: IdempotencyExecuteParams<T>): Promise<T> {
    const rawKey = params.key?.trim();
    if (!rawKey) {
      throw new BadRequestException("Idempotency-Key header is required.");
    }
    if (rawKey.length > 128) {
      throw new BadRequestException("Idempotency-Key header exceeds maximum length of 128 characters.");
    }

    const principal = params.principal?.trim() || "anonymous";
    const route = params.route;
    const statusCode = params.statusCode ?? 200;
    const requestHash = this.computeRequestHash(route, params.body, principal);
    const now = new Date();

    if (!this.prisma.isConnected) {
      const memKey = `${principal}:${route}:${rawKey}`;
      const existingMem = this.memoryStore.get(memKey);
      if (existingMem && existingMem.expiresAt > now.getTime()) {
        if (existingMem.requestHash !== requestHash) {
          throw new ConflictException(
            "Idempotency-Key has already been used with different request parameters.",
          );
        }
        return existingMem.responseBody as T;
      }
      const result = await params.handler();
      if (isDevFallbackFlagEnabled() || process.env.NODE_ENV === "test") {
        this.memoryStore.set(memKey, {
          requestHash,
          responseBody: JSON.parse(JSON.stringify(result ?? null)),
          expiresAt: now.getTime() + DEFAULT_TTL_MS,
        });
      }
      return result;
    }

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: {
        key_route_principal: {
          key: rawKey,
          route,
          principal,
        },
      },
    });

    if (existing) {
      if (existing.expiresAt > now) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            "Idempotency-Key has already been used with different request parameters.",
          );
        }
        this.logger.log(`Idempotent replay served for ${route} (principal: ${principal}).`);
        return existing.responseBody as T;
      }

      // Expired key — clear so caller can re-execute cleanly
      await this.prisma.idempotencyRecord
        .delete({ where: { id: existing.id } })
        .catch(() => undefined);
    }

    const result = await params.handler();
    const serialized = JSON.parse(JSON.stringify(result ?? null));
    const expiresAt = new Date(now.getTime() + DEFAULT_TTL_MS);

    try {
      await this.prisma.idempotencyRecord.create({
        data: {
          key: rawKey,
          route,
          principal,
          requestHash,
          statusCode,
          responseBody: serialized,
          expiresAt,
        },
      });
    } catch (err: any) {
      if (err?.code === "P2002") {
        const winner = await this.prisma.idempotencyRecord.findUnique({
          where: {
            key_route_principal: {
              key: rawKey,
              route,
              principal,
            },
          },
        });
        if (winner) {
          if (winner.requestHash !== requestHash) {
            throw new ConflictException(
              "Idempotency-Key has already been used with different request parameters.",
            );
          }
          return winner.responseBody as T;
        }
      } else {
        throw err;
      }
    }

    return result;
  }
}
