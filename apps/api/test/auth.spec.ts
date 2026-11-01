import { describe, it, expect, beforeEach } from 'vitest';
import { AuthService } from '../src/modules/auth/auth.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Role } from '@ateevibes/shared';
import { isAuthFallbackEnabled, isPaymentSimulationEnabled, isSwaggerEnabled } from '../src/common/mock-mode';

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

  it('authenticates initial admin credentials correctly in offline/bootstrap mode', async () => {
    const result = await authService.adminLogin({
      email: 'admin@ateevibes.com',
      password: TEST_ADMIN_PASSWORD,
    });

    expect(result).toBeDefined();
    expect(result.accessToken).toBeDefined();
    expect(result.refreshToken).toBeDefined();
    expect(result.user.email).toBe('admin@ateevibes.com');
    expect(result.user.role).toBe(Role.OWNER);
  });

  it('rejects invalid admin login credentials', async () => {
    await expect(
      authService.adminLogin({
        email: 'admin@ateevibes.com',
        password: 'WrongPassword!',
      }),
    ).rejects.toThrow('Database offline and credentials do not match bootstrap fallback.');
  });

  it('creates customer account and signs access token', async () => {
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
  });

  it('refreshes token successfully with valid refresh token', async () => {
    const loginResult = await authService.adminLogin({
      email: 'admin@ateevibes.com',
      password: TEST_ADMIN_PASSWORD,
    });

    const refreshed = await authService.refreshToken({
      refreshToken: loginResult.refreshToken,
    });

    expect(refreshed.accessToken).toBeDefined();
    expect(refreshed.user.email).toBe('admin@ateevibes.com');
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
});
