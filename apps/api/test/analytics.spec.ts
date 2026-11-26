import { describe, it, expect, vi } from 'vitest';
import { AnalyticsService } from '../src/modules/analytics/analytics.service';

describe('AnalyticsService Revenue Calculation', () => {
  it('correctly calculates gross and net revenue without double-counting discounts and excludes cancelled orders', async () => {
    const mockPrisma = {
      isConnected: true,
      order: {
        groupBy: vi.fn().mockResolvedValue([
          // Paid, delivered order with discount: grandTotal = 850, discount = 150
          {
            paymentStatus: 'paid',
            status: 'delivered',
            _count: { id: 1 },
            _sum: {
              grandTotal: 850,
              discount: 150,
            },
          },
          // Cancelled order (even if payment status was paid): should be excluded from revenue
          {
            paymentStatus: 'paid',
            status: 'cancelled',
            _count: { id: 1 },
            _sum: {
              grandTotal: 1200,
              discount: 0,
            },
          },
          // Pending order: should be excluded from revenue
          {
            paymentStatus: 'pending',
            status: 'placed',
            _count: { id: 1 },
            _sum: {
              grandTotal: 999,
              discount: 0,
            },
          },
        ]),
        findMany: vi.fn().mockResolvedValue([]),
      },
      variantStock: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      supportTicket: {
        count: vi.fn().mockResolvedValue(0),
      },
      orderItem: {
        groupBy: vi.fn().mockResolvedValue([]),
      },
    } as any;

    const service = new AnalyticsService(mockPrisma);
    const overview = await service.getOverviewMetrics(30);

    expect(overview.totalOrders).toBe(3);
    expect(overview.paidOrdersCount).toBe(2);
    expect(overview.pendingOrdersCount).toBe(1);
    expect(overview.deliveredOrdersCount).toBe(1);

    // Cancelled and pending orders are excluded from revenue.
    // Grand total for the paid non-cancelled order is 850.
    // Discount is 150.
    // Net revenue must be 850 (not 850 - 150 = 700).
    expect(overview.netRevenue).toBe(850);
    // Gross revenue is netRevenue + discountsTotal = 1000.
    expect(overview.grossRevenue).toBe(1000);
  });
});
