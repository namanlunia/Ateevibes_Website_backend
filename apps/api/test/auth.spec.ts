import { describe, it, expect, beforeEach } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '../src/modules/auth/auth.service';
import { JwtStrategy } from '../src/modules/auth/jwt.strategy';
import { RolesGuard } from '../src/common/guards/roles.guard';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Role } from '@ateevibes/shared';
import { isAuthFallbackEnabled, isPaymentSimulationEnabled, isSwaggerEnabled } from '../src/common/mock-mode';
import { validateSecretsOrThrow } from '../src/config/required-env';
import { PrismaService } from '../src/prisma/prisma.service';
import { CheckoutService } from '../src/modules/checkout/checkout.service';
import { ServiceUnavailableException } from '@nestjs/common';

describe('AuthService & Production Mode Safety Tests', () => {
  let authService: AuthService;
  let mockPrisma: any;
  let jwtService: JwtService;
  let configService: ConfigService;

  const TEST_JWT_SECRET = 'test_jwt_secret_must_be_at_least_32_characters_long_aaaa';
  const TEST_REFRESH_SECRET = 'test_jwt_refresh_secret_at_least_32_characters_long_bbbb';
  const TEST_ADMIN_PASSWORD = 'CHANGE_ME_DEV_BOOTSTRAP_PASSWORD_14';

  beforeEach(() => {
    mockPrisma = {
      isConnected: false,
      user: {
        findUnique: () => null,
        create: (args: any) => ({ id: 'usr-123', ...args.data }),
        update: () => null,
      },
      customerProfile: {
        create: () => null,
      },
      auditLog: {
        create: () => null,
      },
    };

    jwtService = new JwtService({ secret: TEST_JWT_SECRET });
    configService = new ConfigService({
      JWT_SECRET: TEST_JWT_SECRET,
      JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
      JWT_EXPIRES_IN: '1d',
      JWT_REFRESH_EXPIRES_IN: '7d',
      ADMIN_EMAIL: 'admin@ateevibes.com',
      ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    });

    authService = new AuthService(mockPrisma, jwtService, configService);
  });

  it('authenticates initial admin credentials correctly in offline/bootstrap mode when ALLOW_DEV_FALLBACKS=true', async () => {
    const prev = process.env.ALLOW_DEV_FALLBACKS;
    process.env.ALLOW_DEV_FALLBACKS = 'true';
    try {
      const result = await authService.adminLogin({
        email: 'admin@ateevibes.com',
        password: TEST_ADMIN_PASSWORD,
      });

      expect(result).toBeDefined();
      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.user.email).toBe('admin@ateevibes.com');
      expect(result.user.role).toBe(Role.OWNER);
    } finally {
      if (prev === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prev;
    }
  });

  it('rejects invalid admin login credentials when ALLOW_DEV_FALLBACKS=true', async () => {
    const prev = process.env.ALLOW_DEV_FALLBACKS;
    process.env.ALLOW_DEV_FALLBACKS = 'true';
    try {
      await expect(
        authService.adminLogin({
          email: 'admin@ateevibes.com',
          password: 'WrongPassword!',
        }),
      ).rejects.toThrow('Database offline and credentials do not match bootstrap fallback.');
    } finally {
      if (prev === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prev;
    }
  });

  it('creates customer account and signs access token in dev fallback mode', async () => {
    const prev = process.env.ALLOW_DEV_FALLBACKS;
    process.env.ALLOW_DEV_FALLBACKS = 'true';
    try {
      const result = await authService.customerSignup({
        name: 'Naman Lunia',
        email: 'naman@ateevibes.com',
        password: 'CustomerPass14Chars!',
        phone: '+919876543210',
      });

      expect(result).toBeDefined();
      expect(result.user.role).toBe(Role.CUSTOMER);
      expect(result.user.email).toBe('naman@ateevibes.com');
      expect(result.accessToken).toBeDefined();
    } finally {
      if (prev === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prev;
    }
  });

  it('refreshes token successfully with valid refresh token in dev fallback mode', async () => {
    const prev = process.env.ALLOW_DEV_FALLBACKS;
    process.env.ALLOW_DEV_FALLBACKS = 'true';
    try {
      const loginResult = await authService.adminLogin({
        email: 'admin@ateevibes.com',
        password: TEST_ADMIN_PASSWORD,
      });

      const refreshed = await authService.refreshToken({
        refreshToken: loginResult.refreshToken,
      });

      expect(refreshed.accessToken).toBeDefined();
      expect(refreshed.user.email).toBe('admin@ateevibes.com');
    } finally {
      if (prev === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prev;
    }
  });

  it('fails closed on DB outage when ALLOW_DEV_FALLBACKS is unset or in production', async () => {
    const prevAllow = process.env.ALLOW_DEV_FALLBACKS;
    const prevEnv = process.env.NODE_ENV;
    try {
      delete process.env.ALLOW_DEV_FALLBACKS;
      expect(isAuthFallbackEnabled({ prismaConnected: false })).toBe(false);
      expect(isPaymentSimulationEnabled(configService, false)).toBe(false);

      await expect(
        authService.adminLogin({ email: 'admin@ateevibes.com', password: TEST_ADMIN_PASSWORD }),
      ).rejects.toThrow();

      process.env.ALLOW_DEV_FALLBACKS = 'true';
      process.env.NODE_ENV = 'production';
      expect(isAuthFallbackEnabled({ prismaConnected: false })).toBe(false);
      expect(isPaymentSimulationEnabled(configService, false)).toBe(false);
      expect(() =>
        validateSecretsOrThrow(
          new ConfigService({
            JWT_SECRET: TEST_JWT_SECRET,
            JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
            ALLOW_DEV_FALLBACKS: 'true',
          }),
        ),
      ).toThrow(/ALLOW_DEV_FALLBACKS/);
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prevAllow;
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('rethrows PrismaService connection error in production and forces pending status in offline checkout fallback', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevAllow = process.env.ALLOW_DEV_FALLBACKS;
    try {
      process.env.NODE_ENV = 'production';
      const fakePrisma = Object.create(PrismaService.prototype);
      fakePrisma.logger = { log: () => undefined, warn: () => undefined, error: () => undefined };
      fakePrisma.$connect = async () => {
        throw new Error('ECONNREFUSED');
      };
      await expect(fakePrisma.onModuleInit()).rejects.toThrow('ECONNREFUSED');

      process.env.NODE_ENV = 'test';
      delete process.env.ALLOW_DEV_FALLBACKS;
      const offlineCheckout = new CheckoutService(
        { isConnected: false } as any,
        { reserveStockForOrder: async () => ({ reserved: true }) } as any,
        configService,
      );
      await expect(
        offlineCheckout.createOrder({
          items: [{ productId: 'classic-oversize-tee-cream', variantId: 'var-1', size: 'M', quantity: 1 }],
          paymentMethod: 'upi' as any,
          address: {
            fullName: 'Naman Lunia',
            phone: '9876543210',
            line1: '123 MG Road',
            city: 'Bengaluru',
            state: 'Karnataka',
            pincode: '560001',
          },
        } as any),
      ).rejects.toThrow(ServiceUnavailableException);

      process.env.ALLOW_DEV_FALLBACKS = 'true';
      const fallbackOrder = await offlineCheckout.createOrder({
        items: [{ productId: 'classic-oversize-tee-cream', variantId: 'var-1', size: 'M', quantity: 1 }],
        paymentMethod: 'upi' as any,
        address: {
          fullName: 'Naman Lunia',
          phone: '9876543210',
          line1: '123 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
        },
      } as any);
      expect(fallbackOrder.paymentStatus).toBe('pending');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevAllow === undefined) delete process.env.ALLOW_DEV_FALLBACKS;
      else process.env.ALLOW_DEV_FALLBACKS = prevAllow;
    }
  });

  it('strictly disables auth fallback and payment simulation in production mode', () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';

      const authFallback = isAuthFallbackEnabled({ prismaConnected: false });
      expect(authFallback).toBe(false);

      const paymentSim = isPaymentSimulationEnabled(configService, false);
      expect(paymentSim).toBe(false);
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('gates swagger documentation so it is absent in production mode', () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(isSwaggerEnabled()).toBe(false);
      expect(isSwaggerEnabled('production')).toBe(false);

      process.env.NODE_ENV = 'development';
      expect(isSwaggerEnabled()).toBe(true);
      expect(isSwaggerEnabled('development')).toBe(true);
      expect(isSwaggerEnabled(undefined)).toBe(true);
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('forces CUSTOMER-only token for staff user logging in via customerLogin and blocks admin endpoint', async () => {
    const passwordHash = await bcrypt.hash('StaffPass123!', 10);
    const connectedPrisma: any = {
      isConnected: true,
      user: {
        findUnique: async () => ({
          id: 'staff-admin-1',
          email: 'staff.admin@ateevibes.com',
          name: 'Admin User',
          role: Role.ADMIN,
          isActive: true,
          passwordHash,
        }),
      },
    };
    const connectedAuth = new AuthService(connectedPrisma, jwtService, configService);
    const loginResult = await connectedAuth.customerLogin({
      email: 'staff.admin@ateevibes.com',
      password: 'StaffPass123!',
    });

    expect(loginResult.user.role).toBe(Role.CUSTOMER);
    const decoded: any = jwtService.verify(loginResult.accessToken, { secret: TEST_JWT_SECRET });
    expect(decoded.role).toBe(Role.CUSTOMER);

    const strategy = new JwtStrategy(configService, connectedPrisma);
    const validatedUser = await strategy.validate(decoded);
    expect(validatedUser.role).toBe(Role.CUSTOMER);

    const reflector = { getAllAndOverride: () => [Role.OWNER, Role.ADMIN] } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const mockContext: any = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user: validatedUser }) }),
    };
    expect(() => guard.canActivate(mockContext)).toThrow(ForbiddenException);
  });

  it('fails fast via validateSecretsOrThrow when secrets or Razorpay placeholders are present in production', () => {
    const originalEnv = process.env.NODE_ENV;
    const savedKeys = [
      'JWT_SECRET',
      'JWT_REFRESH_SECRET',
      'ALLOW_DEV_FALLBACKS',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
    ] as const;
    const saved: Record<string, string | undefined> = {};
    for (const k of savedKeys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    const makeCfg = (envMap: Record<string, string>) => ({
      get: (k: string) => envMap[k],
    });
    try {
      process.env.NODE_ENV = 'production';
      expect(() => validateSecretsOrThrow(makeCfg({}))).toThrow(/JWT_SECRET/);

      expect(() =>
        validateSecretsOrThrow(
          makeCfg({
            JWT_SECRET: TEST_JWT_SECRET,
            JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
            RAZORPAY_KEY_ID: 'rzp_test_placeholder',
            RAZORPAY_KEY_SECRET: 'rzp_secret_placeholder',
            RAZORPAY_WEBHOOK_SECRET: 'rzp_webhook_secret_placeholder',
          }),
        ),
      ).toThrow(/RAZORPAY_KEY_ID/);

      expect(() =>
        validateSecretsOrThrow(
          makeCfg({
            JWT_SECRET: TEST_JWT_SECRET,
            JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
            RAZORPAY_KEY_ID: 'rzp_live_123456',
            RAZORPAY_KEY_SECRET: 'live_secret_xyz_123456789',
            RAZORPAY_WEBHOOK_SECRET: 'live_whsec_xyz_123456789',
          }),
        ),
      ).not.toThrow();
    } finally {
      process.env.NODE_ENV = originalEnv;
      for (const k of savedKeys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
