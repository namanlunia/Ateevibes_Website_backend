import { describe, it, expect, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OrderStatus } from '@ateevibes/shared';
import { ShipmentsService } from '../src/modules/shipments/shipments.service';

describe('ShipmentsService Validation & Progression Tests', () => {
  let shipmentsService: ShipmentsService;
  let mockPrisma: any;
  let mockOrdersService: any;
  let statusTransitions: { id: string; status: OrderStatus }[];
  let currentOrder: any;
  let currentShipment: any;

  beforeEach(() => {
    statusTransitions = [];
    currentOrder = {
      id: 'ATV-SHIP-1',
      status: 'packed',
      paymentMethod: 'upi',
      paymentStatus: 'paid',
    };
    currentShipment = {
      id: 'ship-1',
      orderId: 'ATV-SHIP-1',
      status: 'SHIPPED',
    };

    mockPrisma = {
      isConnected: true,
      order: {
        findUnique: async ({ where }: any) => (where.id === currentOrder?.id ? currentOrder : null),
      },
      shipment: {
        create: async ({ data }: any) => ({ id: 'ship-new', ...data }),
        findUnique: async ({ where }: any) => (where.id === currentShipment?.id ? currentShipment : null),
        update: async ({ data }: any) => {
          currentShipment.status = data.status;
          return currentShipment;
        },
      },
      shipmentEvent: {
        create: async ({ data }: any) => ({ id: 'ev-1', ...data }),
      },
    };

    mockOrdersService = {
      updateStatus: async (id: string, status: OrderStatus) => {
        statusTransitions.push({ id, status });
        return { id, status };
      },
    };

    shipmentsService = new ShipmentsService(mockPrisma, mockOrdersService);
  });

  it('blocks creating shipment when order is not packed', async () => {
    currentOrder.status = 'placed';
    await expect(
      shipmentsService.createShipment({
        orderId: 'ATV-SHIP-1',
        courier: 'Delhivery Express',
        trackingNumber: 'DEL-123',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks creating shipment for unpaid prepaid order', async () => {
    currentOrder.status = 'packed';
    currentOrder.paymentMethod = 'upi';
    currentOrder.paymentStatus = 'pending';

    await expect(
      shipmentsService.createShipment({
        orderId: 'ATV-SHIP-1',
        courier: 'Delhivery Express',
        trackingNumber: 'DEL-123',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('allows creating shipment for packed paid prepaid and packed valid COD orders and routes through OrdersService', async () => {
    const res = await shipmentsService.createShipment({
      orderId: 'ATV-SHIP-1',
      courier: 'Bluedart Express',
      trackingNumber: 'BLU-999',
    });
    expect(res.status).toBe('SHIPPED');
    expect(statusTransitions).toEqual([{ id: 'ATV-SHIP-1', status: OrderStatus.SHIPPED }]);

    currentOrder.paymentMethod = 'cod';
    currentOrder.paymentStatus = 'pending';
    const codRes = await shipmentsService.createShipment({
      orderId: 'ATV-SHIP-1',
      courier: 'Delhivery Express',
      trackingNumber: 'DEL-888',
    });
    expect(codRes.status).toBe('SHIPPED');
  });

  it('enforces event status whitelist and monotonic progression', async () => {
    await expect(
      shipmentsService.addEvent('ship-1', { status: 'BOGUS_STATUS' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      shipmentsService.addEvent('missing-ship', { status: 'IN_TRANSIT' }),
    ).rejects.toThrow(NotFoundException);

    // Valid forward progression: SHIPPED -> IN_TRANSIT -> OUT_FOR_DELIVERY -> DELIVERED
    await shipmentsService.addEvent('ship-1', { status: 'IN_TRANSIT', location: 'Pune Hub' });
    expect(currentShipment.status).toBe('IN_TRANSIT');

    await shipmentsService.addEvent('ship-1', { status: 'OUT_FOR_DELIVERY' });
    expect(statusTransitions).toContainEqual({ id: 'ATV-SHIP-1', status: OrderStatus.OUT_FOR_DELIVERY });

    await shipmentsService.addEvent('ship-1', { status: 'DELIVERED' });
    expect(statusTransitions).toContainEqual({ id: 'ATV-SHIP-1', status: OrderStatus.DELIVERED });

    // Backward progression from DELIVERED -> IN_TRANSIT must reject
    await expect(
      shipmentsService.addEvent('ship-1', { status: 'IN_TRANSIT' }),
    ).rejects.toThrow(BadRequestException);
  });
});
