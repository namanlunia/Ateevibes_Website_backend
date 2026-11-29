import { describe, it, expect, beforeEach } from 'vitest';
import { OrdersService } from '../src/modules/orders/orders.service';
import {
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@ateevibes/shared';

describe('Order Access Control & Security Tests', () => {
  let ordersService: OrdersService;
  let mockPrisma: any;
  let mockInventoryService: any;
  let mockConfigService: any;
  let mockJwtService: any;

  const mockOrderA = {
    id: 'ATV-ORDER-A',
    customerId: 'cust-aaa',
    status: 'placed',
    shippingAddress: {
      fullName: 'Customer A',
      email: 'customer.a@example.com',
      phone: '9876543210',
    },
    items: [],
    payments: [
      {
        id: 'pay-a-1',
        gateway: 'RAZORPAY',
        amount: 1299,
        currency: 'INR',
        status: 'paid',
        gatewayOrderId: 'order_rzp_secret_1',
        gatewayPaymentId: 'pay_rzp_secret_1',
        gatewaySignature: 'hmac_secret_sig_do_not_leak',
      },
    ],
    shipments: [],
    refunds: [],
  };

  const mockOrderB = {
    id: 'ATV-ORDER-B',
    customerId: 'cust-bbb',
    status: 'placed',
    shippingAddress: {
      fullName: 'Customer B',
      email: 'customer.b@example.com',
      phone: '9123456789',
    },
    items: [],
    payments: [
      {
        id: 'pay-a-1',
        gateway: 'RAZORPAY',
        amount: 1299,
        currency: 'INR',
        status: 'paid',
        gatewayOrderId: 'order_rzp_secret_1',
        gatewayPaymentId: 'pay_rzp_secret_1',
        gatewaySignature: 'hmac_secret_sig_do_not_leak',
      },
    ],
    shipments: [],
    refunds: [],
  };

  beforeEach(() => {
    mockPrisma = {
      isConnected: true,
      order: {
        findUnique: async ({ where }: any) => {
          if (where.id === 'ATV-ORDER-A') return { ...mockOrderA };
          if (where.id === 'ATV-ORDER-B') return { ...mockOrderB };
          return null;
        },
        findFirst: async ({ where }: any) => {
          if (where.id?.equals === 'ATV-ORDER-A') return { ...mockOrderA };
          return null;
        },
      },
    };

    mockInventoryService = {
      releaseReservation: async () => {},
    };

    mockConfigService = {
      get: (key: string) => {
        if (key === 'JWT_SECRET') return 'super_secret_test_jwt_key_32_chars';
        if (key === 'ORDER_TOKEN_SECRET') return 'super_secret_order_access_token_key_32';
        return null;
      },
    };

    mockJwtService = {
      verify: (token: string, options?: any) => {
        if (token === 'valid_guest_token_for_order_a') {
          if (options?.audience === 'ateevibes:order-access') {
            return { orderId: 'ATV-ORDER-A', type: 'order_access' };
          }
        }
        if (token === 'wrong_type_order_token') {
          return { orderId: 'ATV-ORDER-A', type: 'access' };
        }
        if (token === 'customer_a_token') {
          if (options?.audience === 'ateevibes:user' && options?.issuer === 'ateevibes-api') {
            return { sub: 'cust-aaa', role: Role.CUSTOMER, email: 'customer.a@example.com' };
          }
        }
        if (token === 'customer_b_token') {
          return { sub: 'cust-bbb', role: Role.CUSTOMER, email: 'customer.b@example.com' };
        }
        if (token === 'admin_token') {
          return { sub: 'admin-001', role: Role.ADMIN, email: 'admin@ateevibes.com' };
        }
        if (token === 'support_token') {
          return { sub: 'support-001', role: Role.SUPPORT_STAFF, email: 'support@ateevibes.com' };
        }
        if (token === 'owner_token') {
          return { sub: 'owner-001', role: Role.OWNER, email: 'owner@ateevibes.com' };
        }
        if (token === 'unprivileged_token') {
          return { sub: 'analyst-001', role: Role.ANALYST, email: 'analyst@ateevibes.com' };
        }
        throw new Error('Invalid token');
      },
      sign: () => 'signed_token',
    };

    ordersService = new OrdersService(
      mockPrisma,
      mockInventoryService,
      mockConfigService,
      mockJwtService,
    );
  });

  it('rejects access when neither auth header nor order token is provided', async () => {
    await expect(
      ordersService.findByIdWithAccess('ATV-ORDER-A', undefined, undefined),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('allows customer A to read their own order A', async () => {
    const order = await ordersService.findByIdWithAccess(
      'ATV-ORDER-A',
      'Bearer customer_a_token',
      undefined,
    );
    expect(order.id).toBe('ATV-ORDER-A');
  });

  it('prevents customer A from reading customer B order (returns 404 to avoid leaking existence)', async () => {
    await expect(
      ordersService.findByIdWithAccess(
        'ATV-ORDER-B',
        'Bearer customer_a_token',
        undefined,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('allows guest with valid X-Order-Token to read only their specific order', async () => {
    const order = await ordersService.findByIdWithAccess(
      'ATV-ORDER-A',
      undefined,
      'valid_guest_token_for_order_a',
    );
    expect(order.id).toBe('ATV-ORDER-A');
  });

  it('prevents guest with order A token from reading order B (returns 403 Forbidden)', async () => {
    await expect(
      ordersService.findByIdWithAccess(
        'ATV-ORDER-B',
        undefined,
        'valid_guest_token_for_order_a',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows ADMIN, SUPPORT_STAFF, and OWNER to read any order', async () => {
    const byAdmin = await ordersService.findByIdWithAccess(
      'ATV-ORDER-A',
      'Bearer admin_token',
      undefined,
    );
    expect(byAdmin.id).toBe('ATV-ORDER-A');

    const bySupport = await ordersService.findByIdWithAccess(
      'ATV-ORDER-B',
      'Bearer support_token',
      undefined,
    );
    expect(bySupport.id).toBe('ATV-ORDER-B');

    const byOwner = await ordersService.findByIdWithAccess(
      'ATV-ORDER-B',
      'Bearer owner_token',
      undefined,
    );
    expect(byOwner.id).toBe('ATV-ORDER-B');
  });

  it('rejects unprivileged staff role without order management permissions with 403', async () => {
    await expect(
      ordersService.findByIdWithAccess(
        'ATV-ORDER-A',
        'Bearer unprivileged_token',
        undefined,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('public lookup requires BOTH order ID and contact, returning generic 404 on missing or mismatch', async () => {
    await expect(ordersService.publicLookup('', 'test@example.com')).rejects.toThrow(
      NotFoundException,
    );
    await expect(ordersService.publicLookup('ATV-ORDER-A', '')).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      ordersService.publicLookup('ATV-NON-EXISTENT', 'customer.a@example.com'),
    ).rejects.toThrow(NotFoundException);
  });

  it('strips gatewaySignature, gatewayOrderId, and gatewayPaymentId from customer and guest order responses', async () => {
    const customerRes = await ordersService.findByIdWithAccess(
      'ATV-ORDER-A',
      'Bearer customer_a_token',
      undefined,
    );
    expect(customerRes.payments[0]).toBeDefined();
    expect(customerRes.payments[0].gatewaySignature).toBeUndefined();
    expect(customerRes.payments[0].gatewayOrderId).toBeUndefined();
    expect(customerRes.payments[0].gatewayPaymentId).toBeUndefined();

    const guestRes = await ordersService.findByIdWithAccess(
      'ATV-ORDER-A',
      undefined,
      'valid_guest_token_for_order_a',
    );
    expect(guestRes.payments[0]).toBeDefined();
    expect(guestRes.payments[0].gatewaySignature).toBeUndefined();
    expect(guestRes.payments[0].gatewayOrderId).toBeUndefined();
    expect(guestRes.payments[0].gatewayPaymentId).toBeUndefined();
  });

  it('rejects partial phone digits in publicLookup and accepts exact normalized full phone', async () => {
    await expect(ordersService.publicLookup('ATV-ORDER-A', '9876543')).rejects.toThrow(NotFoundException);
    const fullMatch = await ordersService.publicLookup('ATV-ORDER-A', '+91 98765-43210');
    expect(fullMatch.id).toBe('ATV-ORDER-A');
    expect(fullMatch.shippingAddress).toBeUndefined();
  });

  it('rejects order token without order_access type', async () => {
    await expect(
      ordersService.findByIdWithAccess('ATV-ORDER-A', undefined, 'wrong_type_order_token'),
    ).rejects.toThrow(ForbiddenException);
  });
});
