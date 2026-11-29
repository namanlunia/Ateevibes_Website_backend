import { describe, it, expect, beforeEach } from 'vitest';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@ateevibes/shared';
import * as crypto from 'crypto';

describe('PaymentsService Signature & Webhook Tests', () => {
  let paymentsService: PaymentsService;
  let mockPrisma: any;
  let mockConfigService: ConfigService;
  let mockInventoryService: any;
  let committedOrderId: string | null = null;

  const testSecret = 'secret_key_test_123';

  beforeEach(() => {
    committedOrderId = null;

    mockPrisma = {
      isConnected: true,
      order: {
        update: async () => ({ id: 'ATV-2026-PAY' }),
      },
      payment: {
        findFirst: async ({ where }: any) => ({
          id: 'pay-record-1',
          orderId: where?.orderId,
          gatewayOrderId: where?.gatewayOrderId,
          amount: 129900,
          order: { id: where?.orderId, grandTotal: 129900 },
        }),
        updateMany: async () => ({ count: 1 }),
      },
    };

    mockConfigService = new ConfigService({
      RAZORPAY_KEY_ID: 'rzp_test_123',
      RAZORPAY_KEY_SECRET: testSecret,
      RAZORPAY_WEBHOOK_SECRET: 'webhook_secret_test_456',
    });

    mockInventoryService = {
      commitReservation: async (orderId: string) => {
        committedOrderId = orderId;
      },
    };

    paymentsService = new PaymentsService(mockPrisma, mockConfigService, mockInventoryService);
  });

  it('verifies genuine HMAC SHA-256 signature and commits inventory reservation', async () => {
    const orderId = 'ATV-2026-PAY';
    const razorpayOrderId = 'order_DAFk872Hkd';
    const razorpayPaymentId = 'pay_9821hdjkh2';

    const text = `${razorpayOrderId}|${razorpayPaymentId}`;
    const validSignature = crypto
      .createHmac('sha256', testSecret)
      .update(text)
      .digest('hex');

    const result = await paymentsService.verifyPaymentSignature({
      orderId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature: validSignature,
    });

    expect(result.success).toBe(true);
    expect(committedOrderId).toBe(orderId);
  });

  it('rejects tampered or forged payment signature with UnauthorizedException', async () => {
    await expect(
      paymentsService.verifyPaymentSignature({
        orderId: 'ATV-2026-PAY',
        razorpayOrderId: 'order_DAFk872Hkd',
        razorpayPaymentId: 'pay_9821hdjkh2',
        razorpaySignature: 'forged_fake_signature_abc123',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(committedOrderId).toBeNull();
  });

  it('rejects createRazorpayOrder and demo_verified in production when keys are missing or placeholders', async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const placeholderConfig = new ConfigService({
        RAZORPAY_KEY_ID: 'rzp_test_placeholder',
        RAZORPAY_KEY_SECRET: 'rzp_secret_placeholder',
      });
      const prodPayments = new PaymentsService(
        {
          isConnected: true,
          order: { findUnique: async () => ({ id: 'ATV-PROD-1', grandTotal: 1299 }) },
          payment: { findFirst: async () => null },
        } as any,
        placeholderConfig,
        mockInventoryService,
      );

      await expect(prodPayments.createRazorpayOrder('ATV-PROD-1')).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        prodPayments.verifyPaymentSignature({
          orderId: 'ATV-PROD-1',
          razorpayOrderId: 'order_sim_1',
          razorpayPaymentId: 'pay_sim_1',
          razorpaySignature: 'demo_verified',
        }),
      ).rejects.toThrow(UnauthorizedException);
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('enforces order ownership and pending status on createRazorpayOrder and handles duplicate verify replay', async () => {
    const jwtSvc = new JwtService({ secret: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa' });
    const cfg = new ConfigService({
      JWT_SECRET: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa',
      RAZORPAY_KEY_ID: 'rzp_test_placeholder',
      RAZORPAY_KEY_SECRET: 'rzp_secret_placeholder',
    });

    const authPrisma: any = {
      isConnected: true,
      order: {
        findUnique: async ({ where }: any) => {
          if (where.id === 'ATV-PAID') {
            return { id: 'ATV-PAID', status: 'placed', paymentStatus: 'paid', grandTotal: 1299, customerId: 'cust-1', shippingAddress: { email: 'c1@test.com' } };
          }
          return { id: 'ATV-OWN-1', status: 'placed', paymentStatus: 'pending', grandTotal: 1299, customerId: 'cust-1', shippingAddress: { email: 'c1@test.com' } };
        },
        update: async () => ({ id: 'ATV-OWN-1', paymentStatus: 'paid' }),
      },
      payment: {
        upsert: async () => ({ id: 'pay-ATV-OWN-1' }),
        findFirst: async () => ({ id: 'pay-ATV-OWN-1', orderId: 'ATV-OWN-1', gatewayOrderId: 'order_sim_1', amount: 1299, order: { id: 'ATV-OWN-1', grandTotal: 1299 } }),
        updateMany: async () => ({ count: 1 }),
      },
    };
    const svc = new PaymentsService(authPrisma, cfg, mockInventoryService, jwtSvc);

    // Missing auth & token -> Unauthorized
    await expect(svc.createRazorpayOrder('ATV-OWN-1')).rejects.toThrow(UnauthorizedException);

    // Different customer -> Forbidden
    const otherUserJwt = jwtSvc.sign(
      { sub: 'cust-other', email: 'other@test.com', role: Role.CUSTOMER },
      { secret: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa', audience: 'ateevibes:user', issuer: 'ateevibes-api' },
    );
    await expect(svc.createRazorpayOrder('ATV-OWN-1', `Bearer ${otherUserJwt}`)).rejects.toThrow(ForbiddenException);

    // Already paid -> BadRequest
    const ownerJwt = jwtSvc.sign(
      { sub: 'cust-1', email: 'c1@test.com', role: Role.CUSTOMER },
      { secret: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa', audience: 'ateevibes:user', issuer: 'ateevibes-api' },
    );
    await expect(svc.createRazorpayOrder('ATV-PAID', `Bearer ${ownerJwt}`)).rejects.toThrow(BadRequestException);

    // Without ALLOW_DEV_FALLBACKS, placeholder keys fail closed
    const prevAllow = process.env.ALLOW_DEV_FALLBACKS;
    delete process.env.ALLOW_DEV_FALLBACKS;
    await expect(svc.createRazorpayOrder('ATV-OWN-1', `Bearer ${ownerJwt}`)).rejects.toThrow(BadRequestException);

    // Valid owner with explicit ALLOW_DEV_FALLBACKS=true -> succeeds in simulation
    process.env.ALLOW_DEV_FALLBACKS = 'true';
    try {
      const res = await svc.createRazorpayOrder('ATV-OWN-1', `Bearer ${ownerJwt}`);
      expect(res.gatewayOrderId).toBeDefined();
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prevAllow;
    }

    // Duplicate verify replay -> succeeds idempotently
    const r1 = await paymentsService.verifyPaymentSignature({
      orderId: 'ATV-2026-PAY',
      razorpayOrderId: 'order_DAFk872Hkd',
      razorpayPaymentId: 'pay_9821hdjkh2',
      razorpaySignature: crypto.createHmac('sha256', testSecret).update('order_DAFk872Hkd|pay_9821hdjkh2').digest('hex'),
    });
    const r2 = await paymentsService.verifyPaymentSignature({
      orderId: 'ATV-2026-PAY',
      razorpayOrderId: 'order_DAFk872Hkd',
      razorpayPaymentId: 'pay_9821hdjkh2',
      razorpaySignature: crypto.createHmac('sha256', testSecret).update('order_DAFk872Hkd|pay_9821hdjkh2').digest('hex'),
    });
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
  });
});
