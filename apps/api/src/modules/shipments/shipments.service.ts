import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { OrderStatus } from '@ateevibes/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { ALLOWED_SHIPMENT_EVENT_STATUSES } from './dto/create-shipment.dto';

const SHIPMENT_STATUS_RANK: Record<string, number> = {
  PENDING_PACKING: 0,
  DISPATCHED: 1,
  SHIPPED: 1,
  IN_TRANSIT: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

@Injectable()
export class ShipmentsService {
  constructor(
    private prisma: PrismaService,
    private ordersService: OrdersService,
  ) {}

  async createShipment(data: {
    orderId: string;
    courier: string;
    trackingNumber: string;
    estimatedDelivery?: string;
    notes?: string;
  }) {
    if (!this.prisma.isConnected) {
      throw new BadRequestException('Database connection required.');
    }

    const order = await this.prisma.order.findUnique({ where: { id: data.orderId } });
    if (!order) throw new NotFoundException(`Order ${data.orderId} not found.`);

    if (order.status !== 'packed') {
      throw new BadRequestException(
        `Order ${data.orderId} must be in 'packed' status before dispatch (current: '${order.status}').`,
      );
    }

    const isPaidPrepaid = order.paymentMethod !== 'cod' && order.paymentStatus === 'paid';
    const isValidCod = order.paymentMethod === 'cod' && order.paymentStatus !== 'failed' && order.paymentStatus !== 'refunded';
    if (!isPaidPrepaid && !isValidCod) {
      throw new BadRequestException(
        `Order ${data.orderId} payment status ('${order.paymentStatus}') is not eligible for dispatch.`,
      );
    }

    const shipment = await this.prisma.shipment.create({
      data: {
        orderId: data.orderId,
        courier: data.courier,
        trackingNumber: data.trackingNumber,
        dispatchDate: new Date(),
        estimatedDelivery: data.estimatedDelivery ? new Date(data.estimatedDelivery) : undefined,
        status: 'SHIPPED',
        notes: data.notes,
        events: {
          create: {
            status: 'DISPATCHED',
            location: 'Ateevibes Mumbai Hub',
            notes: `Dispatched via ${data.courier} (AWB: ${data.trackingNumber})`,
          },
        },
      },
      include: { events: true },
    });

    // Route order transition cleanly through OrdersService state machine
    await this.ordersService.updateStatus(
      data.orderId,
      OrderStatus.SHIPPED,
      `Dispatched via ${data.courier} (AWB: ${data.trackingNumber})`,
    );

    return shipment;
  }

  async addEvent(shipmentId: string, data: { status: string; location?: string; notes?: string }) {
    if (!this.prisma.isConnected) throw new BadRequestException('Database connection required.');

    if (!(ALLOWED_SHIPMENT_EVENT_STATUSES as readonly string[]).includes(data.status)) {
      throw new BadRequestException(`Invalid shipment status '${data.status}'.`);
    }

    const shipment = await this.prisma.shipment.findUnique({ where: { id: shipmentId } });
    if (!shipment) {
      throw new NotFoundException(`Shipment ${shipmentId} not found.`);
    }

    const currentRank = SHIPMENT_STATUS_RANK[shipment.status] ?? 0;
    const nextRank = SHIPMENT_STATUS_RANK[data.status] ?? -1;
    if (nextRank <= currentRank) {
      throw new BadRequestException(
        `Invalid non-monotonic shipment status transition from '${shipment.status}' to '${data.status}'.`,
      );
    }

    const event = await this.prisma.shipmentEvent.create({
      data: {
        shipmentId,
        status: data.status,
        location: data.location,
        notes: data.notes,
      },
    });

    await this.prisma.shipment.update({
      where: { id: shipmentId },
      data: { status: data.status },
    });

    if (data.status === 'OUT_FOR_DELIVERY') {
      await this.ordersService.updateStatus(shipment.orderId, OrderStatus.OUT_FOR_DELIVERY, data.notes);
    } else if (data.status === 'DELIVERED') {
      await this.ordersService.updateStatus(shipment.orderId, OrderStatus.DELIVERED, data.notes);
    }

    return event;
  }

  async track(trackingNumber: string) {
    if (!this.prisma.isConnected) return null;

    const shipment = await this.prisma.shipment.findFirst({
      where: { trackingNumber: { equals: trackingNumber.trim(), mode: 'insensitive' } },
      include: {
        events: { orderBy: { timestamp: 'desc' } },
        order: {
          select: {
            id: true,
            status: true,
            estimatedDeliveryDate: true,
          },
        },
      },
    });

    if (!shipment) {
      throw new NotFoundException(`Shipment with tracking number '${trackingNumber}' not found.`);
    }

    return shipment;
  }
}
