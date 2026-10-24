import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CheckoutService } from '../src/modules/checkout/checkout.service';
import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from '@ateevibes/shared';

describe('Price Chart Parity & Launch Guard Tests', () => {
  const seedProductsPath = path.resolve(__dirname, '../prisma/seed-products.json');
  const products = JSON.parse(fs.readFileSync(seedProductsPath, 'utf-8'));

  const priceChart: Record<string, number> = {
    'prod-105': 699,
    'prod-501': 499,
    'prod-701': 599,
    'prod-711': 599,
    'prod-800': 599,
    'prod-1400': 599,
    'prod-1401': 699,
    'prod-1700-a': 799,
    'prod-1700-b': 799,
    'prod-1007': 799,
  };

  const unconfirmedProductIds = [
    'prod-500',
    'prod-107',
    'prod-600',
    'prod-102',
    'prod-1002',
    'prod-1005',
  ];

  it('matches owner price chart for all confirmed styles in seed data', () => {
    for (const [id, expectedPrice] of Object.entries(priceChart)) {
      const prod = products.find((p: any) => p.id === id);
      expect(prod, `Product ${id} should exist in seed data`).toBeDefined();
      expect(prod.mrp).toBe(expectedPrice);
      expect(prod.priceConfirmed).toBe(true);
    }
  });

  it('preserves priceConfirmed=false for unconfirmed styles (500, 107, 600, 102, 1002, 1005)', () => {
    for (const id of unconfirmedProductIds) {
      const prod = products.find((p: any) => p.id === id);
      expect(prod, `Product ${id} should exist`).toBeDefined();
      expect(prod.priceConfirmed).toBe(false);
    }
  });

  describe('Launch Guard: unconfirmed pricing in production', () => {
    let originalEnv: string | undefined;
    let originalOverride: string | undefined;
    let checkoutService: CheckoutService;
    let mockPrisma: any;
    let mockInventoryService: any;

    beforeEach(() => {
      originalEnv = process.env.NODE_ENV;
      originalOverride = process.env.ALLOW_UNCONFIRMED_PRICES;

      mockPrisma = {
        isConnected: true,
        product: {
          findMany: async ({ where }: any) => {
            if (where.priceConfirmed === false) {
              return [{ id: 'prod-500', name: 'Premium Matty T-Shirt' }];
            }
            return [
              {
                id: 'prod-500',
                name: 'Premium Matty T-Shirt',
                mrp: 599,
                priceConfirmed: false,
                variants: [{ id: 'var-500', colourName: 'Black' }],
              },
            ];
          },
        },
        order: {
          findFirst: async () => null,
          create: async () => ({ id: 'ATV-TEST' }),
        },
      };

      mockInventoryService = {
        reserveStockForOrder: async () => ({ success: true }),
        releaseReservationForCreatedOrder: async () => ({ success: true }),
      };

      checkoutService = new CheckoutService(mockPrisma, mockInventoryService);
    });

    afterEach(() => {
      process.env.NODE_ENV = originalEnv;
      process.env.ALLOW_UNCONFIRMED_PRICES = originalOverride;
    });

    it('rejects createOrder in production when item has priceConfirmed=false and override is false', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_UNCONFIRMED_PRICES;

      await expect(
        checkoutService.createOrder({
          items: [
            {
              productId: 'prod-500',
              variantId: 'var-500',
              size: 'M',
              quantity: 1,
            },
          ],
          paymentMethod: PaymentMethod.UPI,
          shippingAddress: {
            fullName: 'Test User',
            email: 'test@example.com',
            phone: '9876543210',
            addressLine1: 'Address Line',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400001',
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows createOrder in production when ALLOW_UNCONFIRMED_PRICES=true', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_UNCONFIRMED_PRICES = 'true';

      const order = await checkoutService.createOrder({
        items: [
          {
            productId: 'prod-500',
            variantId: 'var-500',
            size: 'M',
            quantity: 1,
          },
        ],
        paymentMethod: PaymentMethod.UPI,
        shippingAddress: {
          fullName: 'Test User',
          email: 'test@example.com',
          phone: '9876543210',
          addressLine1: 'Address Line',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
      });

      expect(order).toBeDefined();
    });
  });
});
