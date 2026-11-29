import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { PrismaService } from "../../prisma/prisma.service";
import { InventoryService } from "../inventory/inventory.service";
import { QuoteCheckoutDto, CreateOrderDto } from "./dto/checkout.dto";
import {
  PaymentMethod,
  PROMO_CODES,
  computeShippingAndTotals,
} from "@ateevibes/shared";
import { serializeOrder } from "../../common/serialize-order";
import { getRequiredSecret } from "../../config/required-env";

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private prisma: PrismaService,
    private inventoryService: InventoryService,
    private configService?: ConfigService,
    private jwtService?: JwtService,
  ) {}

  private resolveCustomerId(explicitCustomerId?: string, authHeader?: string): string | undefined {
    if (explicitCustomerId) return explicitCustomerId;
    if (authHeader && authHeader.startsWith("Bearer ") && this.jwtService && this.configService) {
      try {
        const secret = getRequiredSecret(this.configService, "JWT_SECRET");
        const payload = this.jwtService.verify(authHeader.slice(7).trim(), { secret });
        return payload?.sub || payload?.id || undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  async hasPriorNonCancelledOrder(params: {
    customerId?: string;
    email?: string;
    phone?: string;
  }): Promise<boolean> {
    if (!this.prisma?.order?.findFirst) {
      return false;
    }
    const conditions: any[] = [];
    if (params.customerId) {
      conditions.push({ customerId: params.customerId });
    }
    if (params.email) {
      const cleanEmail = params.email.trim().toLowerCase();
      conditions.push({
        shippingAddress: {
          email: { equals: cleanEmail, mode: "insensitive" },
        },
      });
    }
    if (params.phone) {
      const rawDigits = params.phone.replace(/\D/g, "");
      const cleanPhone = rawDigits.length >= 10 ? rawDigits.slice(-10) : rawDigits;
      if (cleanPhone.length >= 7) {
        conditions.push({
          shippingAddress: {
            phone: { contains: cleanPhone },
          },
        });
      }
    }

    if (conditions.length === 0) {
      return false;
    }

    const priorOrder = await this.prisma.order.findFirst({
      where: {
        status: { not: "cancelled" },
        OR: conditions,
      },
    });

    return !!priorOrder;
  }

  async calculateQuote(dto: QuoteCheckoutDto, customerId?: string, authHeader?: string) {
    const resolvedCustomerId = this.resolveCustomerId(customerId, authHeader);
    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException("Checkout items cannot be empty.");
    }

    let subtotal = 0;
    const resolvedItems: any[] = [];

    if (this.prisma.isConnected) {
      const productIds = Array.from(new Set(dto.items.map((i) => i.productId)));
      const products = await this.prisma.product.findMany({
        where: { id: { in: productIds } },
        include: {
          variants: {
            include: { stockLevels: true },
          },
        },
      });

      const productMap = new Map<string, (typeof products)[number]>(
        products.map((p) => [p.id, p] as const),
      );

      for (const item of dto.items) {
        const product = productMap.get(item.productId);
        if (!product) {
          throw new NotFoundException(`Product ${item.productId} not found.`);
        }

        const variant = product.variants.find((v) => v.id === item.variantId);
        if (!variant) {
          throw new NotFoundException(`Variant ${item.variantId} not found.`);
        }

        const price = Number(product.mrp);
        const lineTotal = price * item.quantity;
        subtotal += lineTotal;

        resolvedItems.push({
          productId: product.id,
          variantId: variant.id,
          productName: product.name,
          colourName: variant.colourName,
          size: item.size,
          unitPrice: price,
          quantity: item.quantity,
          lineTotal,
        });
      }
    } else {
      // Fallback for mocked mode
      for (const item of dto.items) {
        const price = 1299;
        const lineTotal = price * item.quantity;
        subtotal += lineTotal;
        resolvedItems.push({
          productId: item.productId,
          variantId: item.variantId,
          productName: "Ateevibes T-Shirt",
          colourName: "Signature",
          size: item.size,
          unitPrice: price,
          quantity: item.quantity,
          lineTotal,
        });
      }
    }

    // Promo calculation using DB Coupon model (with PROMO_CODES fallback when unseeded/mocked)
    let discount = 0;
    let promoApplied: string | null = null;
    let couponRecord: any = null;
    const cleanPromo = (dto.promoCode || "").trim().toUpperCase();
    const promoDef = PROMO_CODES[cleanPromo];

    if (cleanPromo) {
      if (this.prisma?.isConnected && typeof this.prisma?.coupon?.findUnique === "function") {
        couponRecord = await this.prisma.coupon.findUnique({ where: { code: cleanPromo } });
      }

      if (couponRecord) {
        const now = new Date();
        const withinDates =
          (!couponRecord.validFrom || now >= new Date(couponRecord.validFrom)) &&
          (!couponRecord.validTo || now <= new Date(couponRecord.validTo));
        const withinCap = Number(couponRecord.timesUsed) < Number(couponRecord.usageLimit);
        const meetsMinCart = subtotal >= Number(couponRecord.minCartValue || 0);

        if (couponRecord.isActive && withinDates && withinCap && meetsMinCart) {
          const requiresFirst = Boolean(promoDef?.requiresFirstOrder || cleanPromo === "WELCOME15");
          let isEligible = true;
          if (requiresFirst) {
            const hasPrior = await this.hasPriorNonCancelledOrder({
              customerId: resolvedCustomerId,
              email: dto.email,
              phone: dto.phone,
            });
            if (hasPrior) isEligible = false;
          }
          if (isEligible) {
            const val = Number(couponRecord.discountValue);
            const rawDiscount =
              couponRecord.discountType === "FIXED"
                ? Math.min(subtotal, val)
                : Math.round((subtotal * val) / 100);
            discount =
              couponRecord.maxDiscount != null
                ? Math.min(rawDiscount, Number(couponRecord.maxDiscount))
                : rawDiscount;
            promoApplied = cleanPromo;
          }
        }
      } else if (promoDef) {
        let isEligible = true;
        if (promoDef.requiresFirstOrder) {
          const hasPrior = await this.hasPriorNonCancelledOrder({
            customerId: resolvedCustomerId,
            email: dto.email,
            phone: dto.phone,
          });
          if (hasPrior) {
            isEligible = false;
          }
        }

        if (isEligible) {
          discount = Math.round((subtotal * promoDef.pct) / 100);
          promoApplied = cleanPromo;
        }
      }
    }

    const totals = computeShippingAndTotals({
      subtotal,
      discount,
      isCod: Boolean(dto.isCod),
      isExpress: Boolean(dto.isExpress),
    });

    return {
      subtotal,
      discount,
      shipping: totals.shipping,
      codFee: totals.codFee,
      grandTotal: totals.grandTotal,
      isFreeShipping: totals.amountToFreeShipping,
      items: resolvedItems,
      promoApplied,
    };
  }

  async createOrder(dto: CreateOrderDto, customerId?: string, authHeader?: string) {
    const resolvedCustomerId = this.resolveCustomerId(customerId, authHeader);
    const isCod = dto.paymentMethod === PaymentMethod.COD;
    const quote = await this.calculateQuote(
      {
        items: dto.items,
        promoCode: dto.promoCode,
        isCod,
        isExpress: dto.isExpress,
        email: dto.shippingAddress?.email,
        phone: dto.shippingAddress?.phone,
      },
      resolvedCustomerId,
    );

    if (dto.promoCode && !quote.promoApplied) {
      throw new BadRequestException(
        `Promo code ${dto.promoCode.trim().toUpperCase()} is valid for first order only or is invalid.`,
      );
    }

    // Launch Guard: reject unconfirmed price products in production
    if (
      process.env.NODE_ENV === "production" &&
      process.env.ALLOW_UNCONFIRMED_PRICES !== "true"
    ) {
      if (this.prisma?.isConnected && typeof this.prisma.product?.findMany === "function") {
        const productIds = Array.from(new Set(dto.items.map((i) => i.productId)));
        const unconfirmedProducts = await this.prisma.product.findMany({
          where: {
            id: { in: productIds },
            priceConfirmed: false,
          },
          select: { id: true, name: true },
        });

        if (unconfirmedProducts.length > 0) {
          const names = unconfirmedProducts.map((p) => p.name).join(", ");
          throw new BadRequestException(
            `Cannot place order in production: unconfirmed pricing for ${names}. Set ALLOW_UNCONFIRMED_PRICES=true to override.`,
          );
        }
      }
    }

    const orderId = `ATV-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;

    // Calculate delivery date estimate
    const deliveryDate = new Date();
    deliveryDate.setDate(deliveryDate.getDate() + (dto.isExpress ? 3 : 5));
    const estimatedDeliveryDate = deliveryDate.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });

    // Concurrency-safe atomic stock reservation
    await this.inventoryService.reserveStockForOrder(
      orderId,
      dto.items.map((i) => ({
        variantId: i.variantId,
        size: i.size,
        quantity: i.quantity,
      })),
      15, // 15 minutes reservation window
    );

    if (!this.prisma.isConnected) {
      // Mocked response for demo when db not connected
      const orderTokenSecret =
        this.configService?.get<string>("ORDER_TOKEN_SECRET") ||
        `${this.configService?.get<string>("JWT_SECRET") || "ateevibes_super_secret_jwt_key_2026"}_order_access`;
      const orderToken = this.jwtService
        ? this.jwtService.sign(
            { orderId, type: "order_access" },
            {
              secret: orderTokenSecret,
              audience: "ateevibes:order-access",
              expiresIn: "24h",
            },
          )
        : undefined;
      return {
        id: orderId,
        status: "placed",
        subtotal: quote.subtotal,
        discount: quote.discount,
        shippingFee: quote.shipping,
        codFee: quote.codFee,
        grandTotal: quote.grandTotal,
        paymentMethod: dto.paymentMethod,
        paymentStatus: isCod ? "pending" : "paid",
        estimatedDeliveryDate,
        items: quote.items,
        orderToken,
      };
    }

    try {
      if (
        quote.promoApplied &&
        typeof this.prisma?.coupon?.findUnique === "function" &&
        typeof this.prisma?.coupon?.updateMany === "function"
      ) {
        const couponRow = await this.prisma.coupon.findUnique({ where: { code: quote.promoApplied } });
        if (couponRow) {
          const updated = await this.prisma.coupon.updateMany({
            where: {
              code: quote.promoApplied,
              isActive: true,
              timesUsed: { lt: couponRow.usageLimit },
            },
            data: { timesUsed: { increment: 1 } },
          });
          if (updated.count === 0) {
            throw new BadRequestException(`Promo code ${quote.promoApplied} usage limit reached.`);
          }
        }
      }

      const order = await this.prisma.order.create({
        data: {
          id: orderId,
          customerId: resolvedCustomerId,
          status: "placed",
          subtotal: quote.subtotal,
          discount: quote.discount,
          shippingFee: quote.shipping,
          codFee: quote.codFee,
          grandTotal: quote.grandTotal,
          promoCode: quote.promoApplied,
          paymentMethod: dto.paymentMethod as any,
          paymentStatus: "pending",
          estimatedDeliveryDate,
          shippingAddress: {
            create: {
              fullName: dto.shippingAddress.fullName,
              phone: dto.shippingAddress.phone,
              email: dto.shippingAddress.email,
              addressLine1: dto.shippingAddress.addressLine1,
              addressLine2: dto.shippingAddress.addressLine2,
              landmark: dto.shippingAddress.landmark,
              city: dto.shippingAddress.city,
              state: dto.shippingAddress.state,
              pincode: dto.shippingAddress.pincode,
            },
          },
          items: {
            create: quote.items.map((i: any) => ({
              productId: i.productId,
              variantId: i.variantId,
              sku: `${i.productId}-${i.size}`,
              productName: i.productName,
              colourName: i.colourName,
              size: i.size,
              unitPrice: i.unitPrice,
              quantity: i.quantity,
              subtotal: i.lineTotal,
            })),
          },
          payments: {
            create: {
              amount: quote.grandTotal,
              currency: "INR",
              status: "pending",
            },
          },
        },
        include: {
          items: true,
          shippingAddress: true,
        },
      });

      this.logger.log(`Order ${order.id} created with atomic stock reservations for ${dto.items.length} items.`);
      const orderTokenSecret =
        this.configService?.get<string>("ORDER_TOKEN_SECRET") ||
        `${this.configService?.get<string>("JWT_SECRET") || "ateevibes_super_secret_jwt_key_2026"}_order_access`;
      const orderToken = this.jwtService
        ? this.jwtService.sign(
            { orderId: order.id, type: "order_access" },
            {
              secret: orderTokenSecret,
              audience: "ateevibes:order-access",
              expiresIn: "24h",
            },
          )
        : undefined;
      return {
        ...serializeOrder(order),
        orderToken,
      };
    } catch (err: any) {
      this.logger.error(`Order creation failed for ${orderId}: ${err.message}. Rolling back stock reservation.`);
      await this.inventoryService.releaseReservationForCreatedOrder(orderId);
      throw err;
    }
  }
}
