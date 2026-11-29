import { describe, it, expect, beforeEach } from 'vitest';
import { CheckoutService } from '../src/modules/checkout/checkout.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { PaymentMethod } from '@ateevibes/shared';
import { PrismaThrottlerStorage } from '../src/common/throttler/prisma-throttler.storage';
import { runWithDeadlockRetry } from '../src/common/prisma/retry-deadlock';
import { InventoryCron } from '../src/modules/inventory/inventory.cron';

describe('Promo Abuse & Rate Limit Lockout Tests', () => {
  let checkoutService: CheckoutService;
  let authService: AuthService;
  let mockPrisma: any;
  let mockInventoryService: any;
  let mockJwtService: any;
  let mockConfigService: any;

  beforeEach(() => {
    mockPrisma = {
      isConnected: true,
      product: {
        findMany: async () => [
          {
            id: 'prod-1',
            name: 'Ateevibes Tee',
            mrp: 1000,
            variants: [{ id: 'var-1', colourName: 'Black' }],
          },
        ],
      },
      order: {
        findFirst: async ({ where }: any) => {
          // If checking for email "prior@example.com" or phone "9876543210"
          const conditions = where.OR || [];
          for (const cond of conditions) {
            if (
              cond.shippingAddress?.email?.equals === 'prior@example.com' ||
              cond.shippingAddress?.phone?.contains === '9876543210' ||
              cond.customerId === 'cust-repeat'
            ) {
              return { id: 'ATV-PRIOR-001', status: 'delivered' };
            }
          }
          return null;
        },
        create: async ({ data }: any) => ({
          id: 'ATV-NEW-999',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
      user: {
        findUnique: async ({ where }: any) => {
          if (where.email === 'lockout@test.com') {
            return {
              id: 'user-lockout',
              email: 'lockout@test.com',
              name: 'Lockout User',
              passwordHash: '$2a$10$abcdefghijklmnopqrstuvwxyz1234567890abcdef', // Non-matching hash
              isActive: true,
              role: 'CUSTOMER',
            };
          }
          return null;
        },
      },
      auditLog: {
        create: async () => ({}),
      },
    };

    mockInventoryService = {
      reserveStockForOrder: async () => ({ success: true }),
      releaseReservationForCreatedOrder: async () => ({ success: true }),
    };

    mockJwtService = {
      sign: () => 'mock-jwt-token',
      verify: () => ({ sub: 'user-1', email: 'test@test.com' }),
    };

    mockConfigService = {
      get: (key: string) => {
        if (key === 'JWT_SECRET') return 'test_secret_32_characters_long_12345';
        if (key === 'JWT_REFRESH_SECRET') return 'test_refresh_secret_32_characters_12345';
        return undefined;
      },
    };

    checkoutService = new CheckoutService(
      mockPrisma,
      mockInventoryService,
      mockConfigService,
      mockJwtService,
    );

    authService = new AuthService(
      mockPrisma,
      mockJwtService,
      mockConfigService,
    );
  });

  describe('WELCOME15 First-Order Enforcement for Guests & Customers', () => {
    const checkoutItems = [
      {
        productId: 'prod-1',
        variantId: 'var-1',
        size: 'M',
        quantity: 2, // 2 * 1000 = 2000
      },
    ];

    it('allows WELCOME15 for a new guest with no prior orders', async () => {
      const quote = await checkoutService.calculateQuote({
        items: checkoutItems,
        promoCode: 'WELCOME15',
        email: 'newbie@example.com',
        phone: '9111122222',
      });

      expect(quote.promoApplied).toBe('WELCOME15');
      expect(quote.discount).toBe(Math.round(2000 * 0.15)); // 300
    });

    it('rejects WELCOME15 during quote for guest whose normalised email has a prior non-cancelled order', async () => {
      const quote = await checkoutService.calculateQuote({
        items: checkoutItems,
        promoCode: 'WELCOME15',
        email: '  PRIOR@Example.COM  ',
        phone: '9111122222',
      });

      expect(quote.promoApplied).toBeNull();
      expect(quote.discount).toBe(0);
    });

    it('rejects WELCOME15 during quote for guest whose phone has a prior non-cancelled order', async () => {
      const quote = await checkoutService.calculateQuote({
        items: checkoutItems,
        promoCode: 'WELCOME15',
        email: 'different-email@example.com',
        phone: '+91-98765-43210',
      });

      expect(quote.promoApplied).toBeNull();
      expect(quote.discount).toBe(0);
    });

    it('rejects WELCOME15 during quote for customer whose customerId has a prior order', async () => {
      const quote = await checkoutService.calculateQuote(
        {
          items: checkoutItems,
          promoCode: 'WELCOME15',
          email: 'unknown@example.com',
        },
        'cust-repeat',
      );

      expect(quote.promoApplied).toBeNull();
      expect(quote.discount).toBe(0);
    });

    it('rejects createOrder with BadRequestException when WELCOME15 is attempted by repeat email', async () => {
      await expect(
        checkoutService.createOrder({
          items: checkoutItems,
          promoCode: 'WELCOME15',
          paymentMethod: PaymentMethod.UPI,
          shippingAddress: {
            fullName: 'Repeat Customer',
            email: 'prior@example.com',
            phone: '9555544444',
            addressLine1: 'Road 1',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400001',
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('blocks WELCOME15 even if an authenticated customer changes email 100 times or coupon usageLimit is reached', async () => {
      for (let i = 0; i < 100; i++) {
        const quote = await checkoutService.calculateQuote(
          {
            items: checkoutItems,
            promoCode: 'WELCOME15',
            email: `rotated-${i}@example.com`,
            phone: `9000000${String(i).padStart(3, '0')}`,
          },
          'cust-repeat',
        );
        expect(quote.promoApplied).toBeNull();
        expect(quote.discount).toBe(0);
      }

      // Coupon DB usage limit enforcement
      let timesUsed = 0;
      const cappedPrisma: any = {
        ...mockPrisma,
        isConnected: true,
        product: {
          findMany: async () => [
            { id: 'prod-1', name: 'Tee', mrp: 1000, priceConfirmed: true, variants: [{ id: 'var-1', colourName: 'Black' }] },
          ],
        },
        order: {
          findFirst: async () => null,
          create: async ({ data }: any) => ({ ...data, id: data.id }),
        },
        coupon: {
          findUnique: async () => ({
            code: 'WELCOME15',
            discountType: 'PERCENTAGE',
            discountValue: 15,
            minCartValue: 0,
            usageLimit: 1,
            timesUsed,
            isActive: true,
          }),
          updateMany: async () => {
            if (timesUsed >= 1) return { count: 0 };
            timesUsed += 1;
            return { count: 1 };
          },
        },
      };
      const cappedCheckout = new CheckoutService(cappedPrisma, mockInventoryService, mockConfigService, mockJwtService);
      await cappedCheckout.createOrder({
        items: checkoutItems,
        promoCode: 'WELCOME15',
        paymentMethod: PaymentMethod.COD,
        shippingAddress: {
          fullName: 'First Buyer',
          email: 'first@example.com',
          phone: '9888877777',
          addressLine1: 'St 1',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
      });
      await expect(
        cappedCheckout.createOrder({
          items: checkoutItems,
          promoCode: 'WELCOME15',
          paymentMethod: PaymentMethod.COD,
          shippingAddress: {
            fullName: 'Second Buyer',
            email: 'second@example.com',
            phone: '9777766666',
            addressLine1: 'St 2',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400001',
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Repeated Failed Login Lockout & Rate Limits', () => {
    it('locks out user after 5 failed login attempts for the same email', async () => {
      authService.resetFailedLoginsForTesting();

      // 4 failed attempts should throw generic "Invalid email or password"
      for (let i = 0; i < 4; i++) {
        await expect(
          authService.customerLogin({
            email: 'lockout@test.com',
            password: 'wrong_password',
          }),
        ).rejects.toThrow('Invalid email or password.');
      }

      // 5th failed attempt should trigger lockout
      await expect(
        authService.customerLogin({
          email: 'lockout@test.com',
          password: 'wrong_password',
        }),
      ).rejects.toThrow('Invalid email or password.');

      // 6th attempt should be blocked immediately with lockout message
      await expect(
        authService.customerLogin({
          email: 'lockout@test.com',
          password: 'wrong_password',
        }),
      ).rejects.toThrow('Too many failed login attempts. Please try again later.');
    });

    it('persists LoginAttempt lockout in Postgres across AuthService instances', async () => {
      const store = new Map<string, any>();
      const persistentPrisma: any = {
        isConnected: true,
        user: { findUnique: async () => null },
        loginAttempt: {
          findUnique: async ({ where }: any) => store.get(where.email) || null,
          upsert: async ({ where, create, update }: any) => {
            const next = store.has(where.email) ? { ...store.get(where.email), ...update } : create;
            store.set(where.email, next);
            return next;
          },
          delete: async ({ where }: any) => {
            store.delete(where.email);
          },
        },
      };

      const instanceA = new AuthService(persistentPrisma, mockJwtService, mockConfigService);
      for (let i = 0; i < 5; i += 1) {
        await expect(
          instanceA.customerLogin({ email: 'persist@test.com', password: 'bad' }),
        ).rejects.toThrow('Invalid email or password.');
      }

      // Separate replica/instance after restart sees persisted lock
      const instanceB = new AuthService(persistentPrisma, mockJwtService, mockConfigService);
      await expect(
        instanceB.customerLogin({ email: 'persist@test.com', password: 'bad' }),
      ).rejects.toThrow('Too many failed login attempts. Please try again later.');
    });

    it('tracks Postgres rate-limit buckets, retries P2034 deadlocks, and guards cron with advisory lock', async () => {
      let currentCount = 0;
      const fakePrisma: any = {
        isConnected: true,
        $queryRaw: async () => {
          currentCount += 1;
          return [{ count: currentCount, resetAt: new Date(Date.now() + 60000), blockedUntil: null }];
        },
        $executeRaw: async () => 1,
      };
      const storage = new PrismaThrottlerStorage(fakePrisma);
      const r1 = await storage.increment('ip:route', 60000, 2, 60000, 'default');
      const r2 = await storage.increment('ip:route', 60000, 2, 60000, 'default');
      const r3 = await storage.increment('ip:route', 60000, 2, 60000, 'default');
      expect(r1.isBlocked).toBe(false);
      expect(r2.isBlocked).toBe(false);
      expect(r3.isBlocked).toBe(true);

      let tries = 0;
      const retried = await runWithDeadlockRetry(async () => {
        tries += 1;
        if (tries === 1) {
          const e: any = new Error('Serialization failure');
          e.code = 'P2034';
          throw e;
        }
        return 'ok';
      });
      expect(retried).toBe('ok');
      expect(tries).toBe(2);

      let releasedCalled = false;
      const lockedCron = new InventoryCron(
        {
          releaseExpiredReservations: async () => {
            releasedCalled = true;
            return { released: 0 };
          },
        } as any,
        {
          isConnected: true,
          $queryRaw: async () => [{ locked: false }],
        } as any,
      );
      await lockedCron.handleExpiredReservationsCron();
      expect(releasedCalled).toBe(false);
    });
  });
});
