import { describe, it, expect, vi } from "vitest";
import { ValidationPipe } from "@nestjs/common";
import { InventoryService } from "../src/modules/inventory/inventory.service";
import { SettingsService } from "../src/modules/settings/settings.service";
import { ProductsService } from "../src/modules/products/products.service";
import { UpdateOrderStatusDto } from "../src/modules/orders/dto/update-order-status.dto";
import { UpdateHomepageSectionDto } from "../src/modules/homepage/dto/update-homepage-section.dto";
import { AdminReplyTicketDto } from "../src/modules/support/dto/reply-ticket.dto";
import { CreateOrderDto } from "../src/modules/checkout/dto/checkout.dto";
import { OrderStatus } from "@ateevibes/shared";

describe("DB Pagination, Limit Clamping & Strict Whitelist Validation", () => {
  it("pushes inventory pagination and lowStockOnly filtering directly to Postgres", async () => {
    const findManyCalls: any[] = [];
    const mockPrisma: any = {
      isConnected: true,
      $transaction: async (ops: Promise<any>[]) => Promise.all(ops),
      $queryRaw: vi.fn(async () => [{ total: 1n }]),
      variantStock: {
        findMany: async (args: any) => {
          findManyCalls.push(args);
          return [
            {
              id: "vs-1",
              variantId: "var-1",
              size: "M",
              quantity: 12,
              reserved: 2,
              lowStockThreshold: 3,
              updatedAt: new Date(),
              variant: {
                sku: "ATV-1001-BLK",
                colourName: "Obsidian Black",
                hex: "#141414",
                product: { id: "p-1", name: "Oversized Tee", pno: "1001", status: "active" },
              },
            },
          ];
        },
        count: async () => 25,
      },
    };

    const service = new InventoryService(mockPrisma);
    const res = await service.getInventoryLevels({ search: "Black", page: 2, limit: 500 });

    expect(findManyCalls[0].skip).toBe(100);
    expect(findManyCalls[0].take).toBe(100);
    expect(res.limit).toBe(100);
    expect(res.total).toBe(25);
    expect(res.totalPages).toBe(1);

    await service.getInventoryLevels({ lowStockOnly: true, page: 1, limit: 10 });
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("clamps oversized limit parameters <= 100 across Settings and Products services", async () => {
    const auditTake: number[] = [];
    const productTake: number[] = [];

    const settingsSvc = new SettingsService({
      isConnected: true,
      auditLog: {
        findMany: async ({ take }: any) => {
          auditTake.push(take);
          return [];
        },
      },
    } as any);

    await settingsSvc.getAuditLogs(5000);
    expect(auditTake[0]).toBe(100);

    const productsSvc = new ProductsService({
      isConnected: true,
      product: {
        findUnique: async () => ({ id: "prod-1", categoryId: "cat-1" }),
        findMany: async ({ take }: any) => {
          productTake.push(take);
          return [];
        },
        count: async () => 0,
      },
    } as any);

    await productsSvc.findBestsellers(9999);
    await productsSvc.findNewArrivals(9999);
    await productsSvc.findRelated("prod-1", 9999);
    expect(productTake).toEqual([100, 100, 100]);
  });

  it("rejects non-whitelisted properties under ValidationPipe forbidNonWhitelisted=true", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    });

    await expect(
      pipe.transform(
        { status: OrderStatus.PACKED, unexpectedField: true },
        { type: "body", metatype: UpdateOrderStatusDto },
      ),
    ).rejects.toThrow();

    const validOrderStatus = await pipe.transform(
      { status: OrderStatus.PACKED, note: "Ready for dispatch" },
      { type: "body", metatype: UpdateOrderStatusDto },
    );
    expect(validOrderStatus.status).toBe(OrderStatus.PACKED);

    await expect(
      pipe.transform(
        { title: "Hero", evilExtra: 123 },
        { type: "body", metatype: UpdateHomepageSectionDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        { message: "Hello", isInternalNote: false, hacked: 1 },
        { type: "body", metatype: AdminReplyTicketDto },
      ),
    ).rejects.toThrow();

    const validCheckout = await pipe.transform(
      {
        items: [{ productId: "prod-1", variantId: "var-1", size: "M", quantity: 1 }],
        shippingAddress: {
          fullName: "Naman Lunia",
          phone: "9876543210",
          email: "naman@ateevibes.com",
          addressLine1: "402 Royal Palms",
          city: "Mumbai",
          state: "Maharashtra",
          pincode: "400001",
        },
        paymentMethod: "upi",
      },
      { type: "body", metatype: CreateOrderDto },
    );
    expect(validCheckout.items.length).toBe(1);
  });
});
