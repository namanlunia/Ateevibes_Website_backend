import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdjustStockDto, ReceiveStockDto } from './dto/inventory.dto';
import { runWithDeadlockRetry } from '../../common/prisma/retry-deadlock';
import { InventoryMovementType, ReservationStatus } from '@ateevibes/shared';

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private prisma: PrismaService) {}

  async getInventoryLevels(query?: {
    search?: string;
    lowStockOnly?: boolean;
    page?: number;
    limit?: number;
  }) {
    if (!this.prisma.isConnected) return { items: [], total: 0, page: 1, limit: 20, totalPages: 0 };

    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 20));
    const skip = (page - 1) * limit;
    const search = query?.search?.trim() || '';

    if (query?.lowStockOnly && typeof (this.prisma as any).$queryRaw === 'function') {
      const pattern = `%${search}%`;
      const searchFilter = search
        ? Prisma.sql`AND (pv."sku" ILIKE ${pattern} OR pv."colourName" ILIKE ${pattern} OR p."name" ILIKE ${pattern})`
        : Prisma.empty;

      const countRows = await (this.prisma as any).$queryRaw<Array<{ total: bigint | number }>>`
        SELECT COUNT(*)::bigint AS total
        FROM "VariantStock" vs
        JOIN "ProductVariant" pv ON pv."id" = vs."variantId"
        JOIN "Product" p ON p."id" = pv."productId"
        WHERE (vs."quantity" - vs."reserved") <= vs."lowStockThreshold"
        ${searchFilter}
      `;
      const total = Number(countRows?.[0]?.total ?? 0);

      const rows = await (this.prisma as any).$queryRaw<any[]>`
        SELECT
          vs."id" AS id,
          pv."id" AS "variantId",
          p."id" AS "productId",
          p."name" AS "productName",
          p."pno" AS pno,
          pv."sku" AS sku,
          pv."colourName" AS "colourName",
          pv."hex" AS hex,
          vs."size" AS size,
          vs."quantity" AS "onHand",
          vs."reserved" AS reserved,
          vs."lowStockThreshold" AS "lowStockThreshold",
          vs."updatedAt" AS "updatedAt"
        FROM "VariantStock" vs
        JOIN "ProductVariant" pv ON pv."id" = vs."variantId"
        JOIN "Product" p ON p."id" = pv."productId"
        WHERE (vs."quantity" - vs."reserved") <= vs."lowStockThreshold"
        ${searchFilter}
        ORDER BY (vs."quantity" - vs."reserved") ASC, pv."sku" ASC, vs."size" ASC
        LIMIT ${limit} OFFSET ${skip}
      `;

      const items = rows.map((r: any) => {
        const availableToSell = Math.max(0, Number(r.onHand) - Number(r.reserved));
        return {
          ...r,
          onHand: Number(r.onHand),
          reserved: Number(r.reserved),
          availableToSell,
          lowStockThreshold: Number(r.lowStockThreshold),
          isLowStock: availableToSell <= Number(r.lowStockThreshold) && availableToSell > 0,
          isOutOfStock: availableToSell === 0,
        };
      });

      return {
        items,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    }

    const where = search
      ? {
          variant: {
            OR: [
              { sku: { contains: search, mode: 'insensitive' as const } },
              { colourName: { contains: search, mode: 'insensitive' as const } },
              { product: { name: { contains: search, mode: 'insensitive' as const } } },
            ],
          },
        }
      : undefined;

    const [stockRows, total] = await this.prisma.$transaction([
      this.prisma.variantStock.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ updatedAt: 'desc' }, { size: 'asc' }],
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, pno: true, status: true } },
            },
          },
        },
      }),
      this.prisma.variantStock.count({ where }),
    ]);

    const items = stockRows.map((sl: any) => {
      const availableToSell = Math.max(0, sl.quantity - sl.reserved);
      return {
        id: sl.id,
        variantId: sl.variantId,
        productId: sl.variant.product.id,
        productName: sl.variant.product.name,
        pno: sl.variant.product.pno,
        sku: sl.variant.sku,
        colourName: sl.variant.colourName,
        hex: sl.variant.hex,
        size: sl.size,
        onHand: sl.quantity,
        reserved: sl.reserved,
        availableToSell,
        lowStockThreshold: sl.lowStockThreshold,
        isLowStock: availableToSell <= sl.lowStockThreshold && availableToSell > 0,
        isOutOfStock: availableToSell === 0,
        updatedAt: sl.updatedAt,
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getMovements(limit = 50) {
    if (!this.prisma.isConnected) return [];
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));

    return this.prisma.inventoryMovement.findMany({
      take: safeLimit,
      orderBy: { createdAt: 'desc' },
      include: {
        variant: {
          select: {
            sku: true,
            colourName: true,
            product: { select: { name: true, pno: true } },
          },
        },
      },
    });
  }

  async adjustStock(dto: AdjustStockDto, actorId?: string) {
    if (!this.prisma.isConnected) {
      throw new BadRequestException('Database connection required.');
    }

    return this.prisma.$transaction(async (tx) => {
      const stock = await tx.variantStock.findUnique({
        where: {
          variantId_size: {
            variantId: dto.variantId,
            size: dto.size,
          },
        },
      });

      if (!stock) {
        throw new NotFoundException(`Stock record for variant ${dto.variantId} size ${dto.size} not found.`);
      }

      const newQuantity = stock.quantity + dto.quantityChange;
      if (newQuantity < 0) {
        throw new BadRequestException(`Insufficient stock. Current on-hand is ${stock.quantity}.`);
      }
      if (newQuantity < stock.reserved) {
        throw new BadRequestException(
          `Cannot adjust on-hand stock (${newQuantity}) below active reserved quantity (${stock.reserved}).`,
        );
      }

      const updated = await tx.variantStock.update({
        where: { id: stock.id },
        data: { quantity: newQuantity },
      });

      // Audit movement record
      await tx.inventoryMovement.create({
        data: {
          variantId: dto.variantId,
          size: dto.size,
          type: dto.type as any,
          quantity: dto.quantityChange,
          notes: dto.notes,
          actorId,
        },
      });

      return updated;
    });
  }

  async receiveStock(dto: ReceiveStockDto, actorId?: string) {
    if (!this.prisma.isConnected) {
      throw new BadRequestException('Database connection required.');
    }

    return this.prisma.$transaction(async (tx) => {
      let stock = await tx.variantStock.findUnique({
        where: {
          variantId_size: {
            variantId: dto.variantId,
            size: dto.size,
          },
        },
      });

      if (!stock) {
        stock = await tx.variantStock.create({
          data: {
            variantId: dto.variantId,
            size: dto.size,
            quantity: dto.quantity,
            reserved: 0,
            lowStockThreshold: 3,
          },
        });
      } else {
        stock = await tx.variantStock.update({
          where: { id: stock.id },
          data: { quantity: stock.quantity + dto.quantity },
        });
      }

      await tx.inventoryMovement.create({
        data: {
          variantId: dto.variantId,
          size: dto.size,
          type: 'RECEIVE',
          quantity: dto.quantity,
          referencePOId: dto.referencePOId,
          notes: dto.notes,
          actorId,
        },
      });

      return stock;
    });
  }

  /**
   * Concurrency-safe atomic stock reservation for checkout
   * Ensures availableToSell (quantity - reserved) >= requestedQty
   */
  async reserveStockForOrder(
    orderId: string,
    items: { variantId: string; size: string; quantity: number }[],
    expiresInMinutes = 15,
    txClient?: any,
  ) {
    if (!this.prisma.isConnected) return { success: true };

    const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);

    // Acquire items in deterministic sorted order to prevent deadlock
    const sortedItems = [...items].sort((a, b) => {
      const vComp = a.variantId.localeCompare(b.variantId);
      if (vComp !== 0) return vComp;
      return a.size.localeCompare(b.size);
    });

    const runInTx = async (tx: any) => {
      for (const item of sortedItems) {
        let affectedCount = 1;
        if (typeof tx.$executeRaw === 'function') {
          affectedCount = await tx.$executeRaw`
            UPDATE "VariantStock"
            SET "reserved" = "reserved" + ${item.quantity}, "updatedAt" = NOW()
            WHERE "variantId" = ${item.variantId}
              AND "size" = ${item.size}
              AND ("quantity" - "reserved") >= ${item.quantity}
          `;
        } else {
          // Unit-test mock fallback when Prisma Client mock lacks raw execution
          const stock = await tx.variantStock.findUnique({
            where: {
              variantId_size: {
                variantId: item.variantId,
                size: item.size,
              },
            },
          });
          if (!stock || (stock.quantity - stock.reserved) < item.quantity) {
            affectedCount = 0;
          } else {
            await tx.variantStock.update({
              where: { id: stock.id },
              data: { reserved: { increment: item.quantity } },
            });
            affectedCount = 1;
          }
        }

        if (affectedCount === 0) {
          const exists = await tx.variantStock.findUnique({
            where: {
              variantId_size: {
                variantId: item.variantId,
                size: item.size,
              },
            },
          });
          if (!exists) {
            throw new NotFoundException(
              `Stock record not found for variant ${item.variantId} (${item.size}).`,
            );
          }
          const available = Math.max(0, exists.quantity - exists.reserved);
          throw new ConflictException(
            `Insufficient stock for variant size ${item.size}. Only ${available} available.`,
          );
        }

        // Create reservation record
        await tx.stockReservation.create({
          data: {
            orderId,
            variantId: item.variantId,
            size: item.size,
            quantity: item.quantity,
            status: 'ACTIVE',
            expiresAt,
          },
        });

        // Record movement (RESERVE does not change physical on-hand stock, delta is 0)
        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            size: item.size,
            type: 'RESERVE',
            quantity: 0,
            referenceOrderId: orderId,
            notes: `Reserved ${item.quantity} unit(s) for order ${orderId}`,
          },
        });
      }

      return { success: true, expiresAt };
    };

    if (txClient) {
      return runInTx(txClient);
    }
    return runWithDeadlockRetry(() => this.prisma.$transaction(runInTx));
  }

  /**
   * Commit reservation into permanent physical deduction upon payment verification.
   * Uses atomic claim-before-decrement to prevent concurrent webhook/expiry double-decrements.
   * Accepts an optional transaction client so verify/webhook callers commit atomically.
   */
  async commitReservation(orderId: string, txClient?: any) {
    if (!this.prisma.isConnected && !txClient) return;
    if (txClient) {
      return this.commitReservationWithTx(txClient, orderId);
    }
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction((tx) => this.commitReservationWithTx(tx, orderId)),
    );
  }

  private async commitReservationWithTx(tx: any, orderId: string) {
    const reservations = await tx.stockReservation.findMany({
      where: { orderId, status: 'ACTIVE' },
    });

    if (reservations.length === 0) {
      const allForOrder = await tx.stockReservation.findMany({
        where: { orderId },
      });
      const alreadyCommitted = allForOrder.some((r: any) => r.status === 'COMMITTED');
      if (alreadyCommitted) {
        this.logger.log(`Reservations for order ${orderId} already committed (idempotent).`);
        return;
      }
      throw new ConflictException(
        `Cannot commit stock for order ${orderId}: no ACTIVE stock reservations exist (expired or missing).`,
      );
    }

    for (const res of reservations) {
      if (typeof tx.stockReservation.updateMany === 'function') {
        const claimed = await tx.stockReservation.updateMany({
          where: { id: res.id, status: 'ACTIVE' },
          data: { status: 'COMMITTED' },
        });
        if (claimed.count === 0) {
          continue;
        }
      } else {
        await tx.stockReservation.update({
          where: { id: res.id },
          data: { status: 'COMMITTED' },
        });
      }

      await tx.variantStock.update({
        where: {
          variantId_size: {
            variantId: res.variantId,
            size: res.size,
          },
        },
        data: {
          quantity: { decrement: res.quantity },
          reserved: { decrement: res.quantity },
        },
      });

      await tx.inventoryMovement.create({
        data: {
          variantId: res.variantId,
          size: res.size,
          type: 'COMMIT',
          quantity: -res.quantity,
          referenceOrderId: orderId,
          notes: `Committed physical stock for paid order ${orderId}`,
        },
      });
    }
  }

  /**
   * Release reservation upon checkout expiration or payment failure.
   * Accepts an optional transaction client for atomic rollback with payment failures.
   */
  async releaseReservation(orderId: string, txClient?: any) {
    if (!this.prisma.isConnected && !txClient) return;
    if (txClient) {
      return this.releaseReservationWithTx(txClient, orderId);
    }
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction((tx) => this.releaseReservationWithTx(tx, orderId)),
    );
  }

  private async releaseReservationWithTx(tx: any, orderId: string) {
    const reservations = await tx.stockReservation.findMany({
      where: { orderId, status: 'ACTIVE' },
    });

    for (const res of reservations) {
      if (typeof tx.stockReservation.updateMany === 'function') {
        const claimed = await tx.stockReservation.updateMany({
          where: { id: res.id, status: 'ACTIVE' },
          data: { status: 'RELEASED' },
        });
        if (claimed.count === 0) {
          continue;
        }
      } else {
        await tx.stockReservation.update({
          where: { id: res.id },
          data: { status: 'RELEASED' },
        });
      }

      await tx.variantStock.update({
        where: {
          variantId_size: {
            variantId: res.variantId,
            size: res.size,
          },
        },
        data: {
          reserved: { decrement: res.quantity },
        },
      });

      await tx.inventoryMovement.create({
        data: {
          variantId: res.variantId,
          size: res.size,
          type: 'RELEASE',
          quantity: 0,
          referenceOrderId: orderId,
          notes: `Released ${res.quantity} unit(s) reservation for order ${orderId}`,
        },
      });
    }
  }

  /**
   * Restock physically committed stock when a paid order is cancelled prior to shipment.
   */
  async restockCommittedOrder(orderId: string) {
    if (!this.prisma.isConnected) return;

    return this.prisma.$transaction(async (tx) => {
      const committed = await tx.stockReservation.findMany({
        where: { orderId, status: 'COMMITTED' },
      });

      for (const res of committed) {
        if (typeof tx.stockReservation.updateMany === 'function') {
          const claimed = await tx.stockReservation.updateMany({
            where: { id: res.id, status: 'COMMITTED' },
            data: { status: 'RELEASED' },
          });
          if (claimed.count === 0) continue;
        } else {
          await tx.stockReservation.update({
            where: { id: res.id },
            data: { status: 'RELEASED' },
          });
        }

        await tx.variantStock.update({
          where: {
            variantId_size: {
              variantId: res.variantId,
              size: res.size,
            },
          },
          data: {
            quantity: { increment: res.quantity },
          },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: res.variantId,
            size: res.size,
            type: 'RETURN_RESTOCK',
            quantity: res.quantity,
            referenceOrderId: orderId,
            notes: `Restocked physical stock from cancelled paid order ${orderId}`,
          },
        });
      }
    });
  }

  /**
   * Cron job method: auto-releases expired active stock reservations
   * Claims atomically before decrementing reserved to eliminate races with payment commit.
   */
  async releaseExpiredReservations() {
    if (!this.prisma.isConnected) return { released: 0 };

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const expired = await tx.stockReservation.findMany({
        where: {
          status: "ACTIVE",
          expiresAt: { lt: now },
        },
      });

      let releasedCount = 0;
      for (const res of expired) {
        if (typeof tx.stockReservation.updateMany === 'function') {
          const claimed = await tx.stockReservation.updateMany({
            where: { id: res.id, status: "ACTIVE" },
            data: { status: "EXPIRED" },
          });
          if (claimed.count === 0) continue;
        } else {
          await tx.stockReservation.update({
            where: { id: res.id },
            data: { status: "EXPIRED" },
          });
        }

        await tx.variantStock.update({
          where: {
            variantId_size: {
              variantId: res.variantId,
              size: res.size,
            },
          },
          data: {
            reserved: { decrement: res.quantity },
          },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: res.variantId,
            size: res.size,
            type: "RELEASE",
            quantity: 0,
            referenceOrderId: res.orderId,
            notes: `Auto-released ${res.quantity} unit(s) expired reservation for order ${res.orderId}`,
          },
        });
        releasedCount += 1;
      }

      return { released: releasedCount };
    });
  }

  /**
   * Release active reservations on order creation rollback
   */
  async releaseReservationForCreatedOrder(orderId: string) {
    if (!this.prisma.isConnected) return;

    return this.prisma.$transaction(async (tx) => {
      const reservations = await tx.stockReservation.findMany({
        where: { orderId, status: "ACTIVE" },
      });

      for (const res of reservations) {
        await tx.variantStock.update({
          where: {
            variantId_size: {
              variantId: res.variantId,
              size: res.size,
            },
          },
          data: {
            reserved: { decrement: res.quantity },
          },
        });

        await tx.stockReservation.update({
          where: { id: res.id },
          data: { status: "RELEASED" },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: res.variantId,
            size: res.size,
            type: "RELEASE",
            quantity: 0,
            referenceOrderId: orderId,
            notes: `Rollback reservation (${res.quantity} unit(s)) for failed order creation ${orderId}`,
          },
        });
      }
    });
  }

}
