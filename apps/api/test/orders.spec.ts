import { describe, it, expect, beforeEach } from 'vitest';
import { OrdersService } from '../src/modules/orders/orders.service';
import { BadRequestException } from '@nestjs/common';
import { OrderStatus } from '@ateevibes/shared';

describe('OrdersService Lifecycle Tests', () => {
  let ordersService: OrdersService;
  let mockPrisma: any;
  let mockInventoryService: any;
  let mockConfigService: any;
  let mockJwtService: any;
  let releasedOrderId: string | null = null;

  beforeEach(() => {
    releasedOrderId = null;
    let currentStatus = 'placed';

    mockPrisma = {
      isConnected: true,
      order: {
        findUnique: async () => ({
          id: 'ATV-2026-TEST',
          status: currentStatus,
          subtotal: 1299,
          grandTotal: 1378,
          notes: '',
        }),
        update: async (args: any) => {
          currentStatus = args.data.status;
          return { id: 'ATV-2026-TEST', status: currentStatus };
        },
      },
    };

    mockInventoryService = {
      releaseReservation: async (orderId: string) => {
        releasedOrderId = orderId;
      },
    };

    mockConfigService = { get: () => undefined };
    mockJwtService = {
      verifyAsync: async () => ({ orderId: 'ATV-2026-TEST' }),
      sign: () => 'signed_token',
    };

    ordersService = new OrdersService(mockPrisma, mockInventoryService, mockConfigService, mockJwtService);
  });

  it('allows valid state progression: placed -> packed', async () => {
    const updated = await ordersService.updateStatus('ATV-2026-TEST', OrderStatus.PACKED);
    expect(updated.status).toBe('packed');
  });

  it('rejects illegal status transition: delivered -> placed', async () => {
    // Force current status to delivered
    mockPrisma.order.findUnique = async () => ({
      id: 'ATV-2026-TEST',
      status: 'delivered',
    });

    await expect(
      ordersService.updateStatus('ATV-2026-TEST', OrderStatus.PLACED),
    ).rejects.toThrow(BadRequestException);
  });

  it('releases reserved stock when order is cancelled', async () => {
    mockPrisma.order.findUnique = async () => ({
      id: 'ATV-2026-CANCEL',
      status: 'placed',
    });

    await ordersService.updateStatus('ATV-2026-CANCEL', OrderStatus.CANCELLED);
    expect(releasedOrderId).toBe('ATV-2026-CANCEL');
  });

  it('creates Refund row, sets paymentStatus refunded, and restocks committed stock when cancelling a paid prepaid order', async () => {
    const refunds: any[] = [];
    let restockedOrderId: string | null = null;
    let updatedData: any = null;

    mockPrisma.order.findUnique = async () => ({
      id: 'ATV-2026-PAID-CANCEL',
      status: 'packed',
      paymentMethod: 'upi',
      paymentStatus: 'paid',
      grandTotal: 1599,
      notes: '',
    });
    mockPrisma.order.update = async ({ data }: any) => {
      updatedData = data;
      return { id: 'ATV-2026-PAID-CANCEL', ...data };
    };
    mockPrisma.refund = {
      create: async ({ data }: any) => {
        refunds.push(data);
        return data;
      },
    };
    mockPrisma.payment = {
      updateMany: async () => ({ count: 1 }),
    };
    mockInventoryService.restockCommittedOrder = async (orderId: string) => {
      restockedOrderId = orderId;
    };

    const res = await ordersService.updateStatus(
      'ATV-2026-PAID-CANCEL',
      OrderStatus.CANCELLED,
      'Customer cancelled before dispatch',
    );

    expect(restockedOrderId).toBe('ATV-2026-PAID-CANCEL');
    expect(refunds.length).toBe(1);
    expect(refunds[0].amount).toBe(1599);
    expect(refunds[0].status).toBe('PROCESSED');
    expect(updatedData.paymentStatus).toBe('refunded');
    expect(res.paymentStatus).toBe('refunded');
  });
});
