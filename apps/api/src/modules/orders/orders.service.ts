import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { OrderStatus, Role } from '@ateevibes/shared';
import { serializeOrder } from '../../common/serialize-order';
import { getRequiredSecret } from '../../config/required-env';

function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private prisma: PrismaService,
    private inventoryService: InventoryService,
    private configService: ConfigService,
    private jwtService: JwtService,
  ) {}

  private getOrderTokenSecret(): string {
    const explicit = this.configService.get<string>('ORDER_TOKEN_SECRET');
    if (explicit && explicit.trim().length > 0) {
      return explicit.trim();
    }
    return `${getRequiredSecret(this.configService, 'JWT_SECRET')}_order_access`;
  }

  async findAll(query?: {
    status?: string;
    paymentStatus?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    if (!this.prisma.isConnected) return { items: [], total: 0 };

    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query?.status) where.status = query.status;
    if (query?.paymentStatus) where.paymentStatus = query.paymentStatus;
    if (query?.search) {
      where.OR = [
        { id: { contains: query.search, mode: 'insensitive' } },
        { shippingAddress: { email: { contains: query.search, mode: 'insensitive' } } },
        { shippingAddress: { phone: { contains: query.search } } },
        { shippingAddress: { fullName: { contains: query.search, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          items: true,
          shippingAddress: true,
          payments: { select: { id: true, amount: true, status: true, gateway: true } },
          shipments: true,
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: items.map(serializeOrder),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findById(id: string) {
    if (!this.prisma.isConnected) return null;

    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        shippingAddress: true,
        payments: true,
        shipments: { include: { events: true } },
        refunds: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID '${id}' not found.`);
    }

    return serializeOrder(order);
  }

  private sanitizeOrderForCustomer(order: any) {
    const serialized = serializeOrder(order);
    if (serialized && Array.isArray(serialized.payments)) {
      serialized.payments = serialized.payments.map((p: any) => ({
        id: p.id,
        gateway: p.gateway,
        amount: Number(p.amount),
        currency: p.currency,
        status: p.status,
        createdAt: p.createdAt,
      }));
    }
    return serialized;
  }

  async findByIdWithAccess(id: string, authHeader?: string, orderToken?: string) {
    let order: any = null;
    if (this.prisma.isConnected) {
      order = await this.prisma.order.findUnique({
        where: { id },
        include: {
          items: true,
          shippingAddress: true,
          payments: {
            select: {
              id: true,
              gateway: true,
              amount: true,
              currency: true,
              status: true,
              createdAt: true,
            },
          },
          shipments: { include: { events: true } },
          refunds: true,
        },
      });
    }

    if (!order) {
      throw new NotFoundException(`Order with ID '${id}' not found.`);
    }

    // 1. Guest order access token check
    if (orderToken) {
      try {
        const payload = this.jwtService.verify(orderToken, {
          secret: this.getOrderTokenSecret(),
          audience: 'ateevibes:order-access',
        });
        if (payload && payload.type === 'order_access' && payload.orderId === order.id) {
          return this.sanitizeOrderForCustomer(order);
        }
        throw new ForbiddenException('Invalid order access token for this order.');
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        throw new UnauthorizedException('Invalid or expired order access token.');
      }
    }

    // 2. Authenticated user authorization check
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      let userPayload: any;
      try {
        const jwtSecret = getRequiredSecret(this.configService, 'JWT_SECRET');
        userPayload = this.jwtService.verify(token, {
          secret: jwtSecret,
          audience: 'ateevibes:user',
          issuer: 'ateevibes-api',
        });
      } catch {
        throw new UnauthorizedException('Invalid or expired authentication token.');
      }

      const userRole = userPayload.role;
      const privilegedRoles = [
        Role.ADMIN,
        Role.OWNER,
        Role.FULFILMENT_STAFF,
        Role.SUPPORT_STAFF,
      ];

      if (privilegedRoles.includes(userRole)) {
        return serializeOrder(order);
      }

      if (userRole === Role.CUSTOMER) {
        const customerId = userPayload.sub || userPayload.id;
        const customerEmail = userPayload.email ? userPayload.email.toLowerCase() : null;
        const orderCustomerId = order.customerId;
        const orderEmail = order.shippingAddress?.email
          ? order.shippingAddress.email.toLowerCase()
          : null;

        const isOwner =
          (customerId && orderCustomerId === customerId) ||
          (customerEmail && orderEmail === customerEmail);

        if (isOwner) {
          return this.sanitizeOrderForCustomer(order);
        }

        // Return 404 for other customers' orders to avoid leaking existence
        throw new NotFoundException(`Order with ID '${id}' not found.`);
      }

      throw new ForbiddenException(`Role '${userRole}' is not authorized to read order details.`);
    }

    // 3. Neither token nor auth provided
    throw new UnauthorizedException('Authentication or valid order access token is required.');
  }

  /**
   * Safe public lookup for tracking without exposing customer sensitive data
   */
  async publicLookup(orderId: string, contact: string) {
    if (!this.prisma.isConnected) return null;

    const cleanId = orderId.trim();
    const cleanContact = contact.trim().toLowerCase();
    const normalizedInputPhone = normalizeIndianPhone(cleanContact);
    const rawDigits = cleanContact.replace(/\D/g, '');
    const nonDigitChars = cleanContact.length - rawDigits.length;
    const isPhoneContact = normalizedInputPhone.length >= 10 && nonDigitChars <= 4;
    const isEmailContact = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanContact);
    if (!isPhoneContact && !isEmailContact) {
      throw new NotFoundException('No matching order found for the provided details.');
    }

    const order = await this.prisma.order.findFirst({
      where: {
        id: { equals: cleanId, mode: 'insensitive' },
        ...(!isPhoneContact
          ? { shippingAddress: { email: { equals: cleanContact, mode: 'insensitive' } } }
          : {}),
      },
      select: {
        id: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        estimatedDeliveryDate: true,
        createdAt: true,
        shippingAddress: {
          select: { phone: true, email: true },
        },
        items: {
          select: {
            productName: true,
            colourName: true,
            size: true,
            quantity: true,
            imageUrl: true,
          },
        },
        shipments: {
          select: {
            courier: true,
            trackingNumber: true,
            status: true,
            dispatchDate: true,
            events: {
              select: { status: true, location: true, timestamp: true },
              orderBy: { timestamp: 'desc' },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('No matching order found for the provided details.');
    }

    if (isPhoneContact) {
      const storedPhone = order.shippingAddress?.phone || '';
      if (normalizeIndianPhone(storedPhone) !== normalizedInputPhone) {
        throw new NotFoundException('No matching order found for the provided details.');
      }
    } else if (order.shippingAddress?.email) {
      if (order.shippingAddress.email.toLowerCase() !== cleanContact) {
        throw new NotFoundException('No matching order found for the provided details.');
      }
    }

    const { shippingAddress: _omitted, ...safeOrder } = order;
    return serializeOrder(safeOrder);
  }

  async findByCustomerEmail(email: string) {
    if (!this.prisma.isConnected) return [];

    const orders = await this.prisma.order.findMany({
      where: {
        shippingAddress: { email: { equals: email.trim().toLowerCase(), mode: 'insensitive' } },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        items: true,
        shippingAddress: true,
      },
    });

    return orders.map(serializeOrder);
  }

  async updateStatus(id: string, newStatus: OrderStatus, note?: string) {
    if (!this.prisma.isConnected) {
      throw new BadRequestException('Database connection required.');
    }

    const order = await this.findById(id);

    // Validated state machine transitions
    const validTransitions: Record<string, string[]> = {
      placed: ['packed', 'cancelled'],
      packed: ['shipped', 'cancelled'],
      shipped: ['out_for_delivery', 'delivered'],
      out_for_delivery: ['delivered'],
      delivered: [],
      cancelled: [],
    };

    const allowed = validTransitions[order.status] || [];
    if (!allowed.includes(newStatus)) {
      throw new BadRequestException(
        `Invalid status transition from '${order.status}' to '${newStatus}'.`,
      );
    }

    // If cancelled, release reserved stock (or restock & record refund if paid prepaid)
    let nextPaymentStatus = order.paymentStatus;
    if (newStatus === 'cancelled') {
      await this.inventoryService.releaseReservation(order.id);
      if (order.paymentMethod !== 'cod' && order.paymentStatus === 'paid') {
        if (typeof this.inventoryService.restockCommittedOrder === 'function') {
          await this.inventoryService.restockCommittedOrder(order.id);
        }
        if (typeof this.prisma?.refund?.create === 'function') {
          await this.prisma.refund.create({
            data: {
              orderId: order.id,
              amount: Number(order.grandTotal),
              reason: note || 'Refund issued upon cancellation of paid prepaid order',
              status: 'PROCESSED',
            },
          });
        }
        if (typeof this.prisma?.payment?.updateMany === 'function') {
          await this.prisma.payment.updateMany({
            where: { orderId: order.id },
            data: { status: 'refunded' },
          });
        }
        nextPaymentStatus = 'refunded';
      }
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        status: newStatus as any,
        ...(nextPaymentStatus && nextPaymentStatus !== order.paymentStatus
          ? { paymentStatus: nextPaymentStatus }
          : {}),
        notes: note ? `${order.notes ? order.notes + '\n' : ''}[${new Date().toISOString()}] ${note}` : order.notes,
      },
      include: {
        items: true,
        shippingAddress: true,
        shipments: true,
      },
    });

    this.logger.log(`Order ${id} transitioned from ${order.status} to ${newStatus}.`);
    return serializeOrder(updated);
  }
}
