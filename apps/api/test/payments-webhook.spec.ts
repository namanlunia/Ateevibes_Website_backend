import { describe, it, expect, beforeEach } from 'vitest';
import * as crypto from 'crypto';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { UnauthorizedException } from '@nestjs/common';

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
        findFirst: async () => ({ id: 'pay_rec_123', orderId: 'ATV-TEST-ORDER' }),
        updateMany: async () => ({ count: 1 }),
      },
      order: {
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
    const rawPayloadString = `{\n  "b_custom_field": 12345,\n  "event": "payment.captured",\n  "event_id": "evt_unique_101",\n  "a_first": "test",\n  "payload": {\n    "payment": {\n      "entity": {\n        "id": "pay_987",\n        "notes": { "orderId": "ATV-TEST-ORDER" }\n      }\n    }\n  }\n}`;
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
        payment: { entity: { id: 'pay_999', notes: { orderId: 'ATV-TEST-ORDER' } } },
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
});
