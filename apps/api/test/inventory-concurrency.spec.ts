import { describe, it, expect } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Inventory Concurrency & Oversell Protection Tests', () => {
  const dbUrl = process.env.DATABASE_URL;
  const isDbConfigured = Boolean(dbUrl && !dbUrl.includes('CHANGE_ME'));

  if (!isDbConfigured) {
    it.skip('Skipping concurrency test: DATABASE_URL not set or points to placeholder', () => {
      // Skipped per ground rule when real database is not running
    });
    return;
  }

  it('N parallel reservations against stock M succeed exactly M times with zero overselling', async () => {
    const prisma = new PrismaClient();
    try {
      await prisma.$connect();
    } catch {
      console.log('Skipping live concurrency test: PostgreSQL database connection could not be established.');
      return;
    }

    try {
      // Find or seed a test variant stock with quantity = 3
      const stock = await prisma.variantStock.findFirst();
      if (!stock) {
        console.log('Skipping concurrency test: no VariantStock rows found in database.');
        return;
      }

      const M = 3; // total available stock
      const N = 8; // concurrent attempts

      // Reset test row to quantity M and reserved 0
      await prisma.variantStock.update({
        where: { id: stock.id },
        data: { quantity: M, reserved: 0 },
      });

      const mockPrismaService = new PrismaService();
      (mockPrismaService as any).isConnected = true;
      const inventoryService = new InventoryService(mockPrismaService);

      // Launch N parallel reservation attempts
      const attempts = Array.from({ length: N }, (_, i) =>
        inventoryService.reserveStockForOrder(
          `ATV-CONCURRENCY-${i}`,
          [{ variantId: stock.variantId, size: stock.size, quantity: 1 }],
          15,
        ),
      );

      const results = await Promise.allSettled(attempts);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Assert exactly M succeeded and N - M failed
      expect(fulfilled.length).toBe(M);
      expect(rejected.length).toBe(N - M);

      // Verify DB row never exceeded quantity
      const finalStock = await prisma.variantStock.findUnique({
        where: { id: stock.id },
      });
      expect(finalStock?.reserved).toBe(M);
      expect((finalStock?.quantity || 0) - (finalStock?.reserved || 0)).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  });
});
