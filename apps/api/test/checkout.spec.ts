import { describe, it, expect, beforeEach } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CheckoutService } from '../src/modules/checkout/checkout.service';
import { CheckoutItemDto } from '../src/modules/checkout/dto/checkout.dto';
import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from '@ateevibes/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

describe('CheckoutService Unit Tests', () => {
  let checkoutService: CheckoutService;
  let mockPrisma: any;
  let mockInventoryService: any;

  beforeEach(() => {
    mockPrisma = {
      isConnected: false,
    };

    mockInventoryService = {
      reserveStockForOrder: async () => ({ success: true }),
    };

    checkoutService = new CheckoutService(mockPrisma, mockInventoryService);
  });

  it('rejects checkout quotes with empty items list', async () => {
    await expect(
      checkoutService.calculateQuote({
        items: [],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('calculates standard shipping (₹79) when subtotal is below ₹1499', async () => {
    const quote = await checkoutService.calculateQuote({
      items: [
        {
          productId: 'prod-1',
          variantId: 'var-1',
          size: 'M',
          quantity: 1, // unit price 1299
        },
      ],
      isCod: false,
      isExpress: false,
    });

    expect(quote.subtotal).toBe(1299);
    expect(quote.shipping).toBe(79);
    expect(quote.codFee).toBe(0);
    expect(quote.grandTotal).toBe(1299 + 79);
    expect(quote.isFreeShipping).toBe(1499 - 1299);
  });

  it('unlocks free shipping when subtotal is ₹1499 or above', async () => {
    const quote = await checkoutService.calculateQuote({
      items: [
        {
          productId: 'prod-1',
          variantId: 'var-1',
          size: 'M',
          quantity: 2, // 2 * 1299 = 2598
        },
      ],
      isCod: false,
      isExpress: false,
    });

    expect(quote.subtotal).toBe(2598);
    expect(quote.shipping).toBe(0);
    expect(quote.isFreeShipping).toBe(0);
    expect(quote.grandTotal).toBe(2598);
  });

  it('adds COD fee (₹49) when Cash on Delivery is selected', async () => {
    const quote = await checkoutService.calculateQuote({
      items: [
        {
          productId: 'prod-1',
          variantId: 'var-1',
          size: 'L',
          quantity: 2, // 2598
        },
      ],
      isCod: true,
      isExpress: false,
    });

    expect(quote.codFee).toBe(49);
    expect(quote.grandTotal).toBe(2598 + 49);
  });

  it('applies ATEE10 promo code with 10% discount', async () => {
    const quote = await checkoutService.calculateQuote({
      items: [
        {
          productId: 'prod-1',
          variantId: 'var-1',
          size: 'M',
          quantity: 2, // 2598
        },
      ],
      promoCode: 'ATEE10',
      isCod: false,
      isExpress: false,
    });

    expect(quote.discount).toBe(Math.round(2598 * 10) / 100);
    expect(quote.promoApplied).toBe('ATEE10');
    expect(quote.grandTotal).toBe(Math.round((2598 - quote.discount) * 100) / 100);
  });

  it('rejects fractional (1.5) and oversized (999) quantities in DTO and service', async () => {
    const floatDto = plainToInstance(CheckoutItemDto, {
      productId: 'prod-1',
      variantId: 'var-1',
      size: 'M',
      quantity: 1.5,
    });
    expect((await validate(floatDto)).some((e) => e.property === 'quantity')).toBe(true);

    const maxDto = plainToInstance(CheckoutItemDto, {
      productId: 'prod-1',
      variantId: 'var-1',
      size: 'M',
      quantity: 999,
    });
    expect((await validate(maxDto)).some((e) => e.property === 'quantity')).toBe(true);

    await expect(
      checkoutService.calculateQuote({
        items: [{ productId: 'prod-1', variantId: 'var-1', size: 'M', quantity: 1.5 }],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      checkoutService.calculateQuote({
        items: [{ productId: 'prod-1', variantId: 'var-1', size: 'M', quantity: 999 }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('recomputes authoritative prices from DB with paise rounding parity and retries P2002 collisions', async () => {
    let createCalls = 0;
    const dbPrisma: any = {
      isConnected: true,
      product: {
        findMany: async () => [
          {
            id: 'prod-1',
            name: 'DB Garment',
            mrp: 599,
            priceConfirmed: true,
            variants: [{ id: 'var-1', colourName: 'Pastel Green', stockLevels: [] }],
          },
        ],
      },
      order: {
        findFirst: async () => null,
      },
      $transaction: async (cb: any) => {
        const tx = {
          order: {
            create: async ({ data }: any) => {
              createCalls += 1;
              if (createCalls === 1) {
                const err: any = new Error('Unique constraint failed');
                err.code = 'P2002';
                throw err;
              }
              return { ...data, items: data.items.create, shippingAddress: data.shippingAddress.create };
            },
          },
        };
        return cb(tx);
      },
    };
    const cfg = new ConfigService({ JWT_SECRET: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa' });
    const jwt = new JwtService({ secret: 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa' });
    const dbCheckout = new CheckoutService(dbPrisma, mockInventoryService, cfg, jwt);

    const quote = await dbCheckout.calculateQuote({
      items: [{ productId: 'prod-1', variantId: 'var-1', size: 'M', quantity: 1 }],
      promoCode: 'ATEE10',
      isCod: false,
      isExpress: false,
    });
    // 10% of 599 = 59.9 (paise precision); net = 539.1; + 79 shipping = 618.1
    expect(quote.subtotal).toBe(599);
    expect(quote.discount).toBe(59.9);
    expect(quote.grandTotal).toBe(618.1);

    const created = await dbCheckout.createOrder({
      items: [{ productId: 'prod-1', variantId: 'var-1', size: 'M', quantity: 1 }],
      promoCode: 'ATEE10',
      paymentMethod: PaymentMethod.UPI,
      shippingAddress: {
        fullName: 'Naman Lunia',
        email: 'naman@example.com',
        phone: '9876543210',
        addressLine1: '101 Marine Drive',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400001',
      },
    });
    expect(createCalls).toBe(2);
    expect(created.grandTotal).toBe(618.1);
    expect(created.orderToken).toBeDefined();
  });
});
