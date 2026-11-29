import { describe, it, expect, vi } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { IdempotencyService } from "../src/common/idempotency/idempotency.service";
import { CheckoutController } from "../src/modules/checkout/checkout.controller";
import { PaymentsController } from "../src/modules/payments/payments.controller";
import { ShipmentsController } from "../src/modules/shipments/shipments.controller";
import { InventoryController } from "../src/modules/inventory/inventory.controller";
import { UsersController } from "../src/modules/users/users.controller";

function makePrismaWithStore() {
  const rows: any[] = [];
  return {
    rows,
    prisma: {
      isConnected: true,
      idempotencyRecord: {
        findUnique: async ({ where }: any) => {
          const { key, route, principal } = where.key_route_principal;
          return (
            rows.find((r) => r.key === key && r.route === route && r.principal === principal) || null
          );
        },
        delete: async ({ where }: any) => {
          const idx = rows.findIndex((r) => r.id === where.id);
          if (idx >= 0) rows.splice(idx, 1);
        },
        create: async ({ data }: any) => {
          const dup = rows.find(
            (r) => r.key === data.key && r.route === data.route && r.principal === data.principal,
          );
          if (dup) {
            const err: any = new Error("Unique constraint");
            err.code = "P2002";
            throw err;
          }
          const rec = { id: `idem-${rows.length + 1}`, createdAt: new Date(), ...data };
          rows.push(rec);
          return rec;
        },
      },
    } as any,
  };
}

describe("IdempotencyService & Controller Enforcement", () => {
  it("rejects missing Idempotency-Key with 400 BadRequestException", async () => {
    const { prisma } = makePrismaWithStore();
    const svc = new IdempotencyService(prisma);

    await expect(
      svc.execute({
        key: undefined,
        route: "POST:/api/v1/checkout/create-order",
        principal: "guest",
        body: { a: 1 },
        handler: async () => ({ id: "ATV-1" }),
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      svc.execute({
        key: "   ",
        route: "POST:/api/v1/checkout/create-order",
        principal: "guest",
        body: { a: 1 },
        handler: async () => ({ id: "ATV-1" }),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("replays identical response without re-running handler and throws 409 on payload conflict", async () => {
    const { prisma } = makePrismaWithStore();
    const svc = new IdempotencyService(prisma);
    const handler = vi.fn(async () => ({ id: "ATV-100", status: "placed" }));

    const first = await svc.execute({
      key: "uuid-1",
      route: "POST:/api/v1/checkout/create-order",
      principal: "user:u1",
      body: { items: [{ id: "p1", qty: 1 }], total: 1299 },
      statusCode: 201,
      handler,
    });

    // Different key order still matches canonical hash
    const replay = await svc.execute({
      key: "uuid-1",
      route: "POST:/api/v1/checkout/create-order",
      principal: "user:u1",
      body: { total: 1299, items: [{ qty: 1, id: "p1" }] },
      statusCode: 201,
      handler,
    });

    expect(first).toEqual({ id: "ATV-100", status: "placed" });
    expect(replay).toEqual(first);
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      svc.execute({
        key: "uuid-1",
        route: "POST:/api/v1/checkout/create-order",
        principal: "user:u1",
        body: { items: [{ id: "p1", qty: 2 }], total: 2598 },
        statusCode: 201,
        handler,
      }),
    ).rejects.toThrow(ConflictException);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("requires Idempotency-Key across all 6 mutating controller endpoints", async () => {
    const { prisma } = makePrismaWithStore();
    const svc = new IdempotencyService(prisma);

    const checkoutCtrl = new CheckoutController({ createOrder: vi.fn() } as any, svc);
    const paymentsCtrl = new PaymentsController({ verifyPaymentSignature: vi.fn() } as any, svc);
    const shipmentsCtrl = new ShipmentsController({ createShipment: vi.fn() } as any, svc);
    const inventoryCtrl = new InventoryController(
      { adjustStock: vi.fn(), receiveStock: vi.fn() } as any,
      svc,
    );
    const usersCtrl = new UsersController({ createStaff: vi.fn() } as any, svc);

    await expect(checkoutCtrl.createOrder({} as any, undefined)).rejects.toThrow(BadRequestException);
    await expect(paymentsCtrl.verifyPaymentSignature({} as any, undefined)).rejects.toThrow(BadRequestException);
    await expect(shipmentsCtrl.createShipment({} as any, "u1", undefined)).rejects.toThrow(BadRequestException);
    await expect(inventoryCtrl.adjustStock({} as any, "u1", undefined)).rejects.toThrow(BadRequestException);
    await expect(inventoryCtrl.receiveStock({} as any, "u1", undefined)).rejects.toThrow(BadRequestException);
    await expect(usersCtrl.createStaff({} as any, "u1", undefined)).rejects.toThrow(BadRequestException);
  });
});
