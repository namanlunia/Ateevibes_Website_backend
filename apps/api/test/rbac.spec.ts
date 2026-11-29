import { describe, it, expect, beforeEach } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@ateevibes/shared';
import { CreateStaffDto } from '../src/modules/users/dto/create-staff.dto';
import { UsersService } from '../src/modules/users/users.service';
import { RolesGuard } from '../src/common/guards/roles.guard';

describe('RBAC & Staff Privilege Escalation Guards', () => {
  let usersService: UsersService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      isConnected: true,
      user: {
        findUnique: async () => null,
        create: async ({ data }: any) => ({ id: 'usr-new', ...data }),
        update: async ({ where, data }: any) => ({ id: where.id, ...data }),
      },
    };
    usersService = new UsersService(mockPrisma);
  });

  it('rejects OWNER and CUSTOMER in CreateStaffDto validation', async () => {
    const ownerDto = plainToInstance(CreateStaffDto, {
      email: 'newowner@ateevibes.com',
      name: 'Attempted Owner',
      password: 'StrongPassword123',
      role: Role.OWNER,
    });
    const ownerErrors = await validate(ownerDto);
    expect(ownerErrors.some((e) => e.property === 'role')).toBe(true);

    const customerDto = plainToInstance(CreateStaffDto, {
      email: 'cust@ateevibes.com',
      name: 'Customer Role',
      password: 'StrongPassword123',
      role: Role.CUSTOMER,
    });
    const customerErrors = await validate(customerDto);
    expect(customerErrors.some((e) => e.property === 'role')).toBe(true);

    const validDto = plainToInstance(CreateStaffDto, {
      email: 'support@ateevibes.com',
      name: 'Support Staff',
      password: 'StrongPassword123',
      role: Role.SUPPORT_STAFF,
    });
    const validErrors = await validate(validDto);
    expect(validErrors.length).toBe(0);
  });

  it('throws ForbiddenException in UsersService.createStaff when OWNER role is passed', async () => {
    await expect(
      usersService.createStaff({
        email: 'escalate@ateevibes.com',
        name: 'Escalator',
        password: 'StrongPassword123',
        role: Role.OWNER,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('removes universal OWNER bypass from RolesGuard unless Role.OWNER is explicitly allowed', () => {
    const mockContext = (role: Role): any => ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user: { id: 'u-1', role } }) }),
    });

    const restrictedReflector = { getAllAndOverride: () => [Role.ANALYST] } as unknown as Reflector;
    const restrictedGuard = new RolesGuard(restrictedReflector);
    expect(() => restrictedGuard.canActivate(mockContext(Role.OWNER))).toThrow(ForbiddenException);

    const ownerAllowedReflector = {
      getAllAndOverride: () => [Role.OWNER, Role.ADMIN],
    } as unknown as Reflector;
    const ownerAllowedGuard = new RolesGuard(ownerAllowedReflector);
    expect(ownerAllowedGuard.canActivate(mockContext(Role.OWNER))).toBe(true);
    expect(ownerAllowedGuard.canActivate(mockContext(Role.ADMIN))).toBe(true);
    expect(() => ownerAllowedGuard.canActivate(mockContext(Role.CUSTOMER))).toThrow(ForbiddenException);
  });
});
