import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";

@Injectable()
export class AnalyticsService {
  constructor(private prisma: PrismaService) {}

  async getOverviewMetrics(days = 30) {
    const safeDays = Math.min(365, Math.max(1, Number(days) || 30));
    if (!this.prisma.isConnected) {
      return {
        grossRevenue: 148500,
        netRevenue: 139200,
        totalOrders: 112,
        averageOrderValue: 1325,
        paidOrdersCount: 98,
        pendingOrdersCount: 14,
        deliveredOrdersCount: 86,
        lowStockCount: 4,
        openTicketsCount: 2,
        recentOrders: [],
        topSellingProducts: [],
      };
    }

    const sinceDate = new Date();
    sinceDate.setDate(sinceDate.getDate() - safeDays);

    const [orderGroups, recentOrders, variantStocks, openTickets, topItems] = await Promise.all([
      this.prisma.order.groupBy({
        by: ["paymentStatus", "status"],
        where: { createdAt: { gte: sinceDate } },
        _sum: {
          grandTotal: true,
          discount: true,
        },
        _count: {
          id: true,
        },
      }),
      this.prisma.order.findMany({
        where: { createdAt: { gte: sinceDate } },
        include: { items: true },
        orderBy: { createdAt: "desc" },
        take: 8,
      }),
      this.prisma.variantStock.findMany({
        select: { quantity: true, reserved: true, lowStockThreshold: true },
      }),
      this.prisma.supportTicket.count({
        where: { status: { in: ["OPEN", "IN_PROGRESS"] } },
      }),
      this.prisma.orderItem.groupBy({
        by: ["productName"],
        _sum: { quantity: true, subtotal: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 5,
      }),
    ]);

    let totalOrders = 0;
    let paidOrdersCount = 0;
    let pendingOrdersCount = 0;
    let deliveredOrdersCount = 0;
    let netRevenue = 0;
    let discountsTotal = 0;

    for (const group of orderGroups) {
      const count = group._count.id;
      totalOrders += count;
      if (group.paymentStatus === "paid") {
        paidOrdersCount += count;
      }
      if (group.paymentStatus === "pending") {
        pendingOrdersCount += count;
      }
      if (group.status === "delivered") {
        deliveredOrdersCount += count;
      }

      // Restrict revenue calculation to paid, non-cancelled orders (refunded orders have paymentStatus === "refunded")
      const isEligibleRevenue =
        group.paymentStatus === "paid" &&
        group.status !== "cancelled";

      if (isEligibleRevenue) {
        netRevenue += Number(group._sum.grandTotal || 0);
        discountsTotal += Number(group._sum.discount || 0);
      }
    }

    // Since grandTotal already includes discounts (deducted in contract),
    // gross revenue before discount is netRevenue + discountsTotal.
    const grossRevenue = netRevenue + discountsTotal;
    const averageOrderValue = paidOrdersCount > 0 ? Math.round(grossRevenue / paidOrdersCount) : 0;
    const lowStockCount = variantStocks.filter(
      (vs) => vs.quantity - vs.reserved <= vs.lowStockThreshold,
    ).length;

    return {
      grossRevenue,
      netRevenue,
      totalOrders,
      averageOrderValue,
      paidOrdersCount,
      pendingOrdersCount,
      deliveredOrdersCount,
      lowStockCount,
      openTicketsCount: openTickets,
      topSellingProducts: topItems.map((item) => ({
        name: item.productName,
        unitsSold: item._sum.quantity || 0,
        revenue: Number(item._sum.subtotal || 0),
      })),
      recentOrders,
    };
  }
}
