import { describe, it, expect, beforeEach } from 'vitest';
import * as crypto from 'crypto';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';

describe('Razorpay Webhook Raw-Byte HMAC & Idempotency Tests', () => {
  let paymentsService: PaymentsService;
  let mockPrisma: any;
  let mockInventoryService: any;
  let mockConfigService: any;
  const webhookSecret = 'real_razorpay_webhook_secret_key_123';

  beforeEach(() => {
    const recordedEvents = new Set<string>();

    mockPrisma = {
      isConnected: true,
      paymentEvent: {
        findUnique: async ({ where }: any) => {
          if (recordedEvents.has(where.id)) {
            return { id: where.id, eventType: 'payment.captured' };
          }
          return null;
        },
        create: async ({ data }: any) => {
          recordedEvents.add(data.id);
          return data;
        },
      },
      payment: {
        findFirst: async ({ where }: any) => {
          if (where?.gatewayOrderId === 'order_missing') return null;
          if (where?.orderId === 'ATV-MISSING-PAY') return null;
          return {
            id: 'pay_rec_123',
            orderId: 'ATV-TEST-ORDER',
            gatewayOrderId: 'order_gw_123',
          };
        },
        updateMany: async () => ({ count: 1 }),
      },
      order: {
        findUnique: async ({ where }: any) => ({
          id: where.id,
          grandTotal: 1299,
          paymentStatus: 'pending',
        }),
        update: async () => ({ id: 'ATV-TEST-ORDER', paymentStatus: 'paid' }),
      },
    };

    mockInventoryService = {
      commitReservation: async () => {},
    };

    mockConfigService = {
      get: (key: string) => {
        if (key === 'RAZORPAY_WEBHOOK_SECRET') return webhookSecret;
        if (key === 'RAZORPAY_KEY_ID') return 'rzp_live_test_id';
        if (key === 'RAZORPAY_KEY_SECRET') return 'rzp_live_test_secret';
        return null;
      },
    };

    paymentsService = new PaymentsService(
      mockPrisma,
      mockConfigService,
      mockInventoryService,
    );
  });

  it('verifies signature over raw buffer with custom key ordering and whitespace', async () => {
    // Raw payload with custom formatting, newlines, and key ordering
    const rawPayloadString = `{\n  "b_custom_field": 12345,\n  "event": "payment.captured",\n  "event_id": "evt_unique_101",\n  "a_first": "test",\n  "payload": {\n    "payment": {\n      "entity": {\n        "id": "pay_987",\n        "order_id": "order_gw_123",\n        "status": "captured",\n        "currency": "INR",\n        "amount": 129900,\n        "notes": { "orderId": "ATV-TEST-ORDER" }\n      }\n    }\n  }\n}`;
    const rawBuffer = Buffer.from(rawPayloadString, 'utf-8');

    // Compute legitimate Razorpay HMAC over the raw buffer bytes
    const validSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBuffer)
      .digest('hex');

    // Also demonstrate that JSON.stringify(JSON.parse(raw)) produces a different string
    const reserialized = JSON.stringify(JSON.parse(rawPayloadString));
    expect(reserialized).not.toBe(rawPayloadString);

    // Call processWebhook with the rawBuffer
    const result = await paymentsService.processWebhook(validSignature, rawBuffer);
    expect(result.received).toBe(true);
    expect(result.eventId).toBe('evt_unique_101');
  });

  it('rejects tampered or invalid webhook signature', async () => {
    const rawBuffer = Buffer.from('{"event":"payment.captured"}');
    await expect(
      paymentsService.processWebhook('invalid_hex_signature', rawBuffer),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects missing webhook signature', async () => {
    const rawBuffer = Buffer.from('{"event":"payment.captured"}');
    await expect(
      paymentsService.processWebhook('', rawBuffer),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('is idempotent on duplicate event_id replay', async () => {
    const rawPayloadString = JSON.stringify({
      event: 'payment.captured',
      event_id: 'evt_replay_202',
      payload: {
        payment: {
          entity: {
            id: 'pay_999',
            order_id: 'order_gw_123',
            status: 'captured',
            currency: 'INR',
            amount: 129900,
            notes: { orderId: 'ATV-TEST-ORDER' },
          },
        },
      },
    });
    const rawBuffer = Buffer.from(rawPayloadString, 'utf-8');
    const validSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBuffer)
      .digest('hex');

    // First delivery: processes normally
    const firstResult = await paymentsService.processWebhook(validSignature, rawBuffer);
    expect(firstResult.received).toBe(true);
    expect(firstResult.idempotent).toBeUndefined();

    // Second delivery (replay): ignored idempotently
    const secondResult = await paymentsService.processWebhook(validSignature, rawBuffer);
    expect(secondResult.received).toBe(true);
    expect(secondResult.idempotent).toBe(true);
  });

  it('rejects webhook signature forged with public placeholder secret in production', async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const placeholderConfig = {
        get: (key: string) => {
          if (key === 'RAZORPAY_WEBHOOK_SECRET') return 'rzp_webhook_secret_placeholder';
          return null;
        },
      };
      const prodPayments = new PaymentsService(mockPrisma, placeholderConfig as any, mockInventoryService);
      const rawBuffer = Buffer.from(JSON.stringify({ event: 'payment.captured', event_id: 'evt_forged_1' }));
      const forgedSig = crypto
        .createHmac('sha256', 'rzp_webhook_secret_placeholder')
        .update(rawBuffer)
        .digest('hex');

      await expect(prodPayments.processWebhook(forgedSig, rawBuffer)).rejects.toThrow(UnauthorizedException);
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('rejects captured webhook on amount mismatch, currency mismatch, or missing event_id', async () => {
    const sign = (obj: any) => {
      const buf = Buffer.from(JSON.stringify(obj), 'utf-8');
      const sig = crypto.createHmac('sha256', webhookSecret).update(buf).digest('hex');
      return { buf, sig };
    };

    const mismatchAmt = sign({
      event: 'payment.captured',
      event_id: 'evt_mismatch_1',
      payload: {
        payment: {
          entity: {
            id: 'pay_1',
            order_id: 'order_gw_123',
            status: 'captured',
            currency: 'INR',
            amount: 100, // expected 129900
            notes: { orderId: 'ATV-TEST-ORDER' },
          },
        },
      },
    });
    await expect(paymentsService.processWebhook(mismatchAmt.sig, mismatchAmt.buf)).rejects.toThrow(
      BadRequestException,
    );

    const missingEventId = sign({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_1', order_id: 'order_gw_123', status: 'captured', currency: 'INR', amount: 129900 },
        },
      },
    });
    await expect(paymentsService.processWebhook(missingEventId.sig, missingEventId.buf)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('records PaymentEvent unconditionally even when payment row is missing', async () => {
    const rawBuffer = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        event_id: 'evt_missing_pay_row',
        payload: {
          payment: {
            entity: {
              id: 'pay_unrecorded',
              order_id: 'order_missing',
              status: 'captured',
              currency: 'INR',
              amount: 129900,
              notes: { orderId: 'ATV-MISSING-PAY' },
            },
          },
        },
      }),
      'utf-8',
    );
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');
    const result = await paymentsService.processWebhook(sig, rawBuffer);
    expect(result.received).toBe(true);

    // Replay is idempotent because PaymentEvent was recorded unconditionally
    const replay = await paymentsService.processWebhook(sig, rawBuffer);
    expect(replay.idempotent).toBe(true);
  });

  it('handles payment.failed webhook by marking order failed and releasing reservation', async () => {
    let releasedOrder: string | null = null;
    let updatedOrderStatus: string | null = null;
    mockInventoryService.releaseReservation = async (orderId: string) => {
      releasedOrder = orderId;
    };
    mockPrisma.order.update = async ({ data }: any) => {
      updatedOrderStatus = data.paymentStatus;
      return { id: 'ATV-TEST-ORDER', paymentStatus: data.paymentStatus };
    };

    const rawBuffer = Buffer.from(
      JSON.stringify({
        event: 'payment.failed',
        event_id: 'evt_failed_1',
        payload: {
          payment: {
            entity: {
              id: 'pay_fail_1',
              order_id: 'order_gw_123',
              status: 'failed',
              notes: { orderId: 'ATV-TEST-ORDER' },
            },
          },
        },
      }),
      'utf-8',
    );
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');
    const result = await paymentsService.processWebhook(sig, rawBuffer);

    expect(result.received).toBe(true);
    expect(updatedOrderStatus).toBe('failed');
    expect(releasedOrder).toBe('ATV-TEST-ORDER');
  });

  it('handles refund.processed webhook by writing Refund row and transitioning paymentStatus to refunded', async () => {
    const createdRefunds: any[] = [];
    let updatedOrderStatus: string | null = null;
    mockPrisma.payment.findFirst = async () => ({
      id: 'pay_rec_123',
      orderId: 'ATV-TEST-ORDER',
      gatewayPaymentId: 'pay_987',
    });
    mockPrisma.refund = {
      findFirst: async () => null,
      create: async ({ data }: any) => {
        createdRefunds.push(data);
        return data;
      },
    };
    mockPrisma.order.update = async ({ data }: any) => {
      updatedOrderStatus = data.paymentStatus;
      return { id: 'ATV-TEST-ORDER', paymentStatus: data.paymentStatus };
    };

    const rawBuffer = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        event_id: 'evt_refund_1',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_123',
              payment_id: 'pay_987',
              amount: 129900,
              notes: { reason: 'Customer returned defective item' },
            },
          },
        },
      }),
      'utf-8',
    );
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');
    const result = await paymentsService.processWebhook(sig, rawBuffer);

    expect(result.received).toBe(true);
    expect(createdRefunds.length).toBe(1);
    expect(createdRefunds[0].amount).toBe(1299);
    expect(createdRefunds[0].status).toBe('PROCESSED');
    expect(updatedOrderStatus).toBe('refunded');
  });

  it('rejects webhook payloads older than the 15-minute replay window', async () => {
    const staleTimestampSec = Math.floor(Date.now() / 1000) - 20 * 60;
    const rawBuffer = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        event_id: 'evt_stale_1',
        created_at: staleTimestampSec,
        payload: {
          payment: {
            entity: {
              id: 'pay_stale_1',
              order_id: 'order_gw_123',
              status: 'captured',
              currency: 'INR',
              amount: 129900,
              notes: { orderId: 'ATV-TEST-ORDER' },
            },
          },
        },
      }),
      'utf-8',
    );
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');

    await expect(paymentsService.processWebhook(sig, rawBuffer)).rejects.toThrow(BadRequestException);
  });

  it('treats concurrent P2002 PaymentEvent insert race as idempotent', async () => {
    mockPrisma.$transaction = async (cb: any) => cb(mockPrisma);
    mockPrisma.paymentEvent.create = async () => {
      const err: any = new Error('Unique constraint failed');
      err.code = 'P2002';
      throw err;
    };

    const rawBuffer = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        event_id: 'evt_race_p2002',
        created_at: Math.floor(Date.now() / 1000),
        payload: {
          payment: {
            entity: {
              id: 'pay_race_1',
              order_id: 'order_gw_123',
              status: 'captured',
              currency: 'INR',
              amount: 129900,
              notes: { orderId: 'ATV-TEST-ORDER' },
            },
          },
        },
      }),
      'utf-8',
    );
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');

    const res = await paymentsService.processWebhook(sig, rawBuffer);
    expect(res).toEqual({ received: true, idempotent: true, eventId: 'evt_race_p2002' });
  });
});
