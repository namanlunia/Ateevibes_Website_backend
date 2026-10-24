import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AdjustStockDto, ReceiveStockDto } from './dto/inventory.dto';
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

    const variants = await this.prisma.productVariant.findMany({
      where: query?.search
        ? {
            OR: [
              { sku: { contains: query.search, mode: 'insensitive' } },
              { colourName: { contains: query.search, mode: 'insensitive' } },
              { product: { name: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : undefined,
      include: {
        product: { select: { id: true, name: true, pno: true, status: true } },
        stockLevels: true,
      },
    });

    const results = variants.flatMap((v) =>
      v.stockLevels.map((sl) => {
        const availableToSell = Math.max(0, sl.quantity - sl.reserved);
        const isLowStock = availableToSell <= sl.lowStockThreshold && availableToSell > 0;
        const isOutOfStock = availableToSell === 0;

        return {
          id: sl.id,
          variantId: v.id,
          productId: v.product.id,
          productName: v.product.name,
          pno: v.product.pno,
          sku: v.sku,
          colourName: v.colourName,
          hex: v.hex,
          size: sl.size,
          onHand: sl.quantity,
          reserved: sl.reserved,
          availableToSell,
          lowStockThreshold: sl.lowStockThreshold,
          isLowStock,
          isOutOfStock,
          updatedAt: sl.updatedAt,
        };
      }),
    );

    const filtered = query?.lowStockOnly
      ? results.filter((r) => r.isLowStock || r.isOutOfStock)
      : results;

    const total = filtered.length;
    const items = filtered.slice(skip, skip + limit);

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

    return this.prisma.inventoryMovement.findMany({
      take: limit,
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
  ) {
    if (!this.prisma.isConnected) return { success: true };

    const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);

    // Acquire items in deterministic sorted order to prevent deadlock
    const sortedItems = [...items].sort((a, b) => {
      const vComp = a.variantId.localeCompare(b.variantId);
      if (vComp !== 0) return vComp;
      return a.size.localeCompare(b.size);
    });

    return this.prisma.$transaction(async (tx) => {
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

        // Record movement
        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            size: item.size,
            type: 'RESERVE',
            quantity: -item.quantity,
            referenceOrderId: orderId,
            notes: `Checkout reservation for order ${orderId}`,
          },
        });
      }

      return { success: true, expiresAt };
    });
  }

  /**
   * Commit reservation into permanent physical deduction upon payment verification
   */
  async commitReservation(orderId: string) {
    if (!this.prisma.isConnected) return;

    return this.prisma.$transaction(async (tx) => {
      const reservations = await tx.stockReservation.findMany({
        where: { orderId, status: 'ACTIVE' },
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
            quantity: { decrement: res.quantity },
            reserved: { decrement: res.quantity },
          },
        });

        await tx.stockReservation.update({
          where: { id: res.id },
          data: { status: 'COMMITTED' },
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
    });
  }

  /**
   * Release reservation upon checkout expiration or payment failure
   */
  async releaseReservation(orderId: string) {
    if (!this.prisma.isConnected) return;

    return this.prisma.$transaction(async (tx) => {
      const reservations = await tx.stockReservation.findMany({
        where: { orderId, status: 'ACTIVE' },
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
          data: { status: 'RELEASED' },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: res.variantId,
            size: res.size,
            type: 'RELEASE',
            quantity: res.quantity,
            referenceOrderId: orderId,
            notes: `Released expired/cancelled reservation for order ${orderId}`,
          },
        });
      }
    });
  }

  /**
   * Cron job method: auto-releases expired active stock reservations
   * Decrements variantStock.reserved by quantity, sets status EXPIRED,
   * and creates an inventoryMovement of type RELEASE.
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

      for (const res of expired) {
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
          data: { status: "EXPIRED" },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: res.variantId,
            size: res.size,
            type: "RELEASE",
            quantity: res.quantity,
            referenceOrderId: res.orderId,
            notes: `Auto-released expired reservation for order ${res.orderId}`,
          },
        });
      }

      return { released: expired.length };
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
            quantity: res.quantity,
            referenceOrderId: orderId,
            notes: `Rollback reservation for failed order creation ${orderId}`,
          },
        });
      }
    });
  }

}
