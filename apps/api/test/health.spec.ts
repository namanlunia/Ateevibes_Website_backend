import { describe, it, expect, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from '../src/modules/health/health.controller';

describe('HealthController', () => {
  it('returns ok payload when the database responds', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const controller = new HealthController(prisma as never);

    const result = await controller.check();

    expect(result).toEqual({ success: true, status: 'ok', db: 'connected' });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('maps a database outage to 503', async () => {
    const prisma = { $queryRaw: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
    const controller = new HealthController(prisma as never);

    await expect(controller.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
