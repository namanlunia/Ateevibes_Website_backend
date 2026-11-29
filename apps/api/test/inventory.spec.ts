import { describe, it, expect, beforeEach } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import { AdjustStockDto, ReceiveStockDto } from '../src/modules/inventory/dto/inventory.dto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { InventoryMovementType } from '@ateevibes/shared';

describe('InventoryService Concurrency & Reservation Tests', () => {
  let inventoryService: InventoryService;
  let mockPrisma: any;
  let simulatedStock: { quantity: number; reserved: number };
  let simulatedReservations: any[];
  let simulatedMovements: any[];

  beforeEach(() => {
    simulatedStock = { quantity: 10, reserved: 0 };
    simulatedReservations = [];
    simulatedMovements = [];

    mockPrisma = {
      isConnected: true,
      $transaction: async (cb: any) => {
        const tx = {
          variantStock: {
            findUnique: async () => ({ ...simulatedStock }),
            update: async (args: any) => {
              if (args.data.reserved?.increment) {
                simulatedStock.reserved += args.data.reserved.increment;
              }
              if (args.data.reserved?.decrement) {
                simulatedStock.reserved -= args.data.reserved.decrement;
              }
              if (args.data.quantity?.decrement) {
                simulatedStock.quantity -= args.data.quantity.decrement;
              }
              return { ...simulatedStock };
            },
          },
          stockReservation: {
            create: async (args: any) => {
              const rec = { id: `res-${Date.now()}`, ...args.data };
              simulatedReservations.push(rec);
              return rec;
            },
            findMany: async (args: any) => {
              return simulatedReservations.filter(
                (r) => r.orderId === args.where.orderId && r.status === args.where.status,
              );
            },
            update: async (args: any) => {
              const res = simulatedReservations.find((r) => r.id === args.where.id);
              if (res) Object.assign(res, args.data);
              return res;
            },
            updateMany: async (args: any) => {
              let count = 0;
              for (const res of simulatedReservations) {
                if (
                  (!args.where.id || res.id === args.where.id) &&
                  (!args.where.status || res.status === args.where.status)
                ) {
                  Object.assign(res, args.data);
                  count += 1;
                }
              }
              return { count };
            },
          },
          inventoryMovement: {
            create: async (args: any) => {
              simulatedMovements.push(args.data);
              return args.data;
            },
          },
        };
        return cb(tx);
      },
    };

    inventoryService = new InventoryService(mockPrisma);
  });

  it('atomically reserves stock for valid quantity and increments reserved quota', async () => {
    const res = await inventoryService.reserveStockForOrder(
      'ORDER-001',
      [{ variantId: 'var-1', size: 'M', quantity: 3 }],
      15,
    );

    expect(res.success).toBe(true);
    expect(simulatedStock.quantity).toBe(10);
    expect(simulatedStock.reserved).toBe(3); // 10 physical, 3 reserved, 7 available to sell
    expect(simulatedReservations.length).toBe(1);
    expect(simulatedReservations[0].status).toBe('ACTIVE');
  });

  it('rejects reservation attempt when requested quantity exceeds available stock', async () => {
    // Current stock has 10 physical, 0 reserved
    // Attempting to reserve 12 units must throw ConflictException
    await expect(
      inventoryService.reserveStockForOrder(
        'ORDER-002',
        [{ variantId: 'var-1', size: 'M', quantity: 12 }],
        15,
      ),
    ).rejects.toThrow(ConflictException);

    expect(simulatedStock.reserved).toBe(0);
  });

  it('commits reservation into permanent physical deduction when order is paid', async () => {
    // First reserve 4 units
    await inventoryService.reserveStockForOrder(
      'ORDER-003',
      [{ variantId: 'var-1', size: 'M', quantity: 4 }],
      15,
    );

    expect(simulatedStock.reserved).toBe(4);

    // Commit upon payment
    await inventoryService.commitReservation('ORDER-003');

    // Physical stock decrements by 4, reservation released
    expect(simulatedStock.quantity).toBe(6);
    expect(simulatedStock.reserved).toBe(0);
    expect(simulatedReservations[0].status).toBe('COMMITTED');
  });

  it('releases reservation back to available pool when order is cancelled or expires', async () => {
    // Reserve 2 units
    await inventoryService.reserveStockForOrder(
      'ORDER-004',
      [{ variantId: 'var-1', size: 'L', quantity: 2 }],
      15,
    );

    expect(simulatedStock.reserved).toBe(2);

    // Release upon cancellation
    await inventoryService.releaseReservation('ORDER-004');

    expect(simulatedStock.quantity).toBe(10); // Physical untouched
    expect(simulatedStock.reserved).toBe(0); // Reserved hold cleared
    expect(simulatedReservations[0].status).toBe('RELEASED');
  });

  it('prevents adjusting stock below active reserved count and validates DTO bounds', async () => {
    await inventoryService.reserveStockForOrder('ORDER-ADJ-1', [{ variantId: 'var-1', size: 'M', quantity: 4 }], 15);
    await expect(
      inventoryService.adjustStock({
        variantId: 'var-1',
        size: 'M',
        quantityChange: -7, // 10 - 7 = 3 < 4 reserved
        type: InventoryMovementType.ADJUSTMENT,
      }),
    ).rejects.toThrow(BadRequestException);

    const badReceive = plainToInstance(ReceiveStockDto, {
      variantId: 'var-1',
      size: 'M',
      quantity: 0,
    });
    expect((await validate(badReceive)).length).toBeGreaterThan(0);

    const floatAdjust = plainToInstance(AdjustStockDto, {
      variantId: 'var-1',
      size: 'M',
      quantityChange: 1.5,
      type: 'INVALID_TYPE',
    });
    expect((await validate(floatAdjust)).length).toBeGreaterThan(0);
  });

  it('rejects commitReservation after expiry (zero ACTIVE reservations) and avoids webhook/cron double-decrement race', async () => {
    await expect(inventoryService.commitReservation('ORDER-NEVER-RESERVED')).rejects.toThrow(ConflictException);

    // Reserve 2 units expiring in the past
    await inventoryService.reserveStockForOrder('ORDER-RACE-1', [{ variantId: 'var-1', size: 'M', quantity: 2 }], -1);
    simulatedReservations[0].expiresAt = new Date(Date.now() - 60000);

    // Simulate concurrent cron releaseExpiredReservations and commitReservation
    mockPrisma.$transaction = async (cb: any) => {
      const tx = {
        variantStock: {
          findUnique: async () => ({ ...simulatedStock }),
          update: async (args: any) => {
            if (args.data.reserved?.decrement) simulatedStock.reserved -= args.data.reserved.decrement;
            if (args.data.quantity?.decrement) simulatedStock.quantity -= args.data.quantity.decrement;
            return { ...simulatedStock };
          },
        },
        stockReservation: {
          findMany: async ({ where }: any) =>
            simulatedReservations.filter(
              (r) =>
                (!where.orderId || r.orderId === where.orderId) &&
                (!where.status || r.status === where.status),
            ),
          updateMany: async ({ where, data }: any) => {
            let count = 0;
            for (const r of simulatedReservations) {
              if (r.id === where.id && r.status === where.status) {
                Object.assign(r, data);
                count += 1;
              }
            }
            return { count };
          },
        },
        inventoryMovement: {
          create: async ({ data }: any) => {
            simulatedMovements.push(data);
            return data;
          },
        },
      };
      return cb(tx);
    };

    const [cronRes, commitRes] = await Promise.allSettled([
      inventoryService.releaseExpiredReservations(),
      inventoryService.commitReservation('ORDER-RACE-1'),
    ]);

    // At most one should decrement reserved (total reserved must return to 0, never negative!)
    expect(simulatedStock.reserved).toBe(0);
    expect([8, 10]).toContain(simulatedStock.quantity);
    expect(cronRes.status).toBe('fulfilled');
    expect(commitRes.status === 'fulfilled' || commitRes.status === 'rejected').toBe(true);
  });

  it('reconciles movement ledger deltas: RESERVE/RELEASE log 0 on-hand delta and only COMMIT subtracts', async () => {
    await inventoryService.reserveStockForOrder('ORDER-REC-1', [{ variantId: 'var-1', size: 'M', quantity: 3 }], 15);
    await inventoryService.releaseReservation('ORDER-REC-1');

    await inventoryService.reserveStockForOrder('ORDER-REC-2', [{ variantId: 'var-1', size: 'M', quantity: 4 }], 15);
    await inventoryService.commitReservation('ORDER-REC-2');

    const ledgerSum = simulatedMovements.reduce((sum, m) => sum + m.quantity, 0);
    expect(simulatedMovements.filter((m) => m.type === 'RESERVE').every((m) => m.quantity === 0)).toBe(true);
    expect(simulatedMovements.filter((m) => m.type === 'RELEASE').every((m) => m.quantity === 0)).toBe(true);
    expect(ledgerSum).toBe(simulatedStock.quantity - 10);
  });

  it('executes the real atomic $executeRaw SQL path when available on transaction', async () => {
    let rawSqlCalls = 0;
    const rawPrisma: any = {
      isConnected: true,
      $transaction: async (cb: any) => {
        const tx = {
          $executeRaw: async (_strings: TemplateStringsArray, qty: number) => {
            rawSqlCalls += 1;
            if (simulatedStock.quantity - simulatedStock.reserved >= qty) {
              simulatedStock.reserved += qty;
              return 1;
            }
            return 0;
          },
          variantStock: {
            findUnique: async () => ({ ...simulatedStock }),
          },
          stockReservation: {
            create: async ({ data }: any) => {
              simulatedReservations.push(data);
              return data;
            },
          },
          inventoryMovement: {
            create: async ({ data }: any) => {
              simulatedMovements.push(data);
              return data;
            },
          },
        };
        return cb(tx);
      },
    };
    const svc = new InventoryService(rawPrisma);
    const ok = await svc.reserveStockForOrder('ORDER-RAW-1', [{ variantId: 'var-1', size: 'M', quantity: 4 }], 15);
    expect(ok.success).toBe(true);
    expect(rawSqlCalls).toBe(1);
    expect(simulatedStock.reserved).toBe(4);

    await expect(
      svc.reserveStockForOrder('ORDER-RAW-2', [{ variantId: 'var-1', size: 'M', quantity: 8 }], 15),
    ).rejects.toThrow(ConflictException);
    expect(rawSqlCalls).toBe(2);
  });
});
