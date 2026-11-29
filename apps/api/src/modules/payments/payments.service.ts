import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
  Optional,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import * as crypto from "crypto";
import { Role } from "@ateevibes/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { InventoryService } from "../inventory/inventory.service";
import {
  isDevFallbackFlagEnabled,
  isPaymentSimulationEnabled,
} from "../../common/mock-mode";
import { getRequiredSecret } from "../../config/required-env";

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private inventoryService: InventoryService,
    @Optional() private jwtService?: JwtService,
  ) {}

  private getOrderTokenSecret(): string {
    const explicit = this.configService.get<string>("ORDER_TOKEN_SECRET");
    if (explicit && explicit.trim().length > 0) return explicit.trim();
    return `${getRequiredSecret(this.configService, "JWT_SECRET")}_order_access`;
  }

  private verifyOrderOwnership(
    order: { id: string; customerId?: string | null; shippingAddress?: { email?: string | null } | null },
    authHeader?: string,
    orderToken?: string,
  ) {
    if (!this.jwtService) {
      return;
    }

    if (orderToken) {
      try {
        const payload = this.jwtService.verify(orderToken, {
          secret: this.getOrderTokenSecret(),
          audience: "ateevibes:order-access",
        });
        if (payload && payload.type === "order_access" && payload.orderId === order.id) {
          return;
        }
        throw new ForbiddenException("Invalid order access token for this order.");
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        throw new UnauthorizedException("Invalid or expired order access token.");
      }
    }

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      let userPayload: any;
      try {
        const jwtSecret = getRequiredSecret(this.configService, "JWT_SECRET");
        userPayload = this.jwtService.verify(token, {
          secret: jwtSecret,
          audience: "ateevibes:user",
          issuer: "ateevibes-api",
        });
      } catch {
        throw new UnauthorizedException("Invalid or expired authentication token.");
      }

      if ([Role.ADMIN, Role.OWNER].includes(userPayload.role)) {
        return;
      }

      const customerId = userPayload.sub || userPayload.id;
      const customerEmail = userPayload.email ? userPayload.email.toLowerCase() : null;
      const orderEmail = order.shippingAddress?.email ? order.shippingAddress.email.toLowerCase() : null;
      if (
        (customerId && order.customerId === customerId) ||
        (customerEmail && orderEmail === customerEmail)
      ) {
        return;
      }
      throw new ForbiddenException("Not authorized to initiate payment for this order.");
    }

    throw new UnauthorizedException("Order access token or authentication is required to initiate payment.");
  }

  async createRazorpayOrder(orderId: string, authHeader?: string, orderToken?: string) {
    const isSimulation = isPaymentSimulationEnabled(
      this.configService,
      this.prisma.isConnected,
    );
    const keyId = this.configService.get<string>("RAZORPAY_KEY_ID");
    const keySecret = this.configService.get<string>("RAZORPAY_KEY_SECRET");
    const hasRealKeys = Boolean(
      keyId &&
        keyId !== "rzp_test_placeholder" &&
        keySecret &&
        keySecret !== "rzp_secret_placeholder",
    );

    if (!this.prisma.isConnected) {
      if (process.env.NODE_ENV === "production" || !isSimulation) {
        throw new BadRequestException("Payment gateway is unavailable in offline mode.");
      }
      return {
        id: `order_mock_${Date.now()}`,
        gatewayOrderId: `order_mock_${Date.now()}`,
        currency: "INR",
        amount: 129900,
        status: "created",
        isSimulation: true,
      };
    }

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { shippingAddress: { select: { email: true } } },
    });

    if (!order) {
      throw new BadRequestException(`Order ${orderId} not found.`);
    }

    this.verifyOrderOwnership(order, authHeader, orderToken);

    if (order.status === "cancelled") {
      throw new BadRequestException(`Cannot initiate payment for cancelled order ${orderId}.`);
    }
    if (order.paymentStatus && order.paymentStatus !== "pending") {
      throw new BadRequestException(
        `Order ${orderId} payment is already '${order.paymentStatus}' and cannot be re-initiated.`,
      );
    }

    // Amount in paise
    const amountInPaise = Math.round(Number(order.grandTotal) * 100);

    // Reject missing or placeholder credentials in production or when simulation is disabled
    if (!hasRealKeys) {
      if (process.env.NODE_ENV === "production" || !isSimulation) {
        throw new BadRequestException("Razorpay payment gateway credentials are not configured.");
      }

      const mockGatewayOrderId = `order_sim_${Date.now()}`;
      await this.prisma.payment.upsert({
        where: { id: `pay-${order.id}` },
        update: { gatewayOrderId: mockGatewayOrderId, gateway: "RAZORPAY_SIMULATION", amount: order.grandTotal },
        create: {
          id: `pay-${order.id}`,
          orderId: order.id,
          gateway: "RAZORPAY_SIMULATION",
          gatewayOrderId: mockGatewayOrderId,
          amount: order.grandTotal,
          currency: "INR",
          status: "pending",
        },
      });

      return {
        gatewayOrderId: mockGatewayOrderId,
        amount: amountInPaise,
        currency: "INR",
        keyId: "rzp_test_placeholder",
        isSimulation: true,
      };
    }

    // Call Razorpay API with Basic Auth
    try {
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: "INR",
          receipt: order.id,
          notes: { orderId: order.id },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new BadRequestException(data.error?.description || "Gateway error");
      }

      const existingPayment = await this.prisma.payment.findFirst({
        where: { orderId: order.id },
      });
      await this.prisma.payment.upsert({
        where: { id: existingPayment?.id || `pay-${order.id}` },
        update: {
          gateway: "RAZORPAY",
          gatewayOrderId: data.id,
          amount: order.grandTotal,
          currency: "INR",
          status: "pending",
        },
        create: {
          id: `pay-${order.id}`,
          orderId: order.id,
          gateway: "RAZORPAY",
          gatewayOrderId: data.id,
          amount: order.grandTotal,
          currency: "INR",
          status: "pending",
        },
      });

      return {
        gatewayOrderId: data.id,
        amount: data.amount,
        currency: data.currency,
        keyId,
        isSimulation: false,
      };
    } catch (err: any) {
      this.logger.error(`Razorpay order creation failed: ${err.message}`);
      throw new BadRequestException("Failed to initiate payment gateway transaction.");
    }
  }

  async verifyPaymentSignature(body: {
    orderId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) {
    const isSimulation = isPaymentSimulationEnabled(
      this.configService,
      this.prisma.isConnected,
    );
    const rawKeySecret = this.configService.get<string>("RAZORPAY_KEY_SECRET");
    const isPlaceholderSecret =
      !rawKeySecret || rawKeySecret.trim() === "" || rawKeySecret.trim() === "rzp_secret_placeholder";

    if ((!isSimulation || process.env.NODE_ENV === "production") && isPlaceholderSecret) {
      throw new UnauthorizedException("Razorpay secret is not configured for payment verification.");
    }

    const keySecret = isPlaceholderSecret ? "rzp_secret_placeholder" : rawKeySecret.trim();

    if (this.prisma.isConnected) {
      // Look up payment row by { orderId, gatewayOrderId }
      const paymentRecord = await this.prisma.payment.findFirst({
        where: {
          orderId: body.orderId,
          gatewayOrderId: body.razorpayOrderId,
        },
        include: {
          order: true,
        },
      });

      if (!paymentRecord) {
        if (!isSimulation || process.env.NODE_ENV === "production") {
          throw new BadRequestException("Payment session not found for this order.");
        }
      } else {
        // Verify payment record amount matches the order grandTotal
        const orderGrandTotal = paymentRecord.order ? Number(paymentRecord.order.grandTotal) : null;
        const paymentAmount = Number(paymentRecord.amount);
        if (orderGrandTotal !== null && paymentAmount !== orderGrandTotal) {
          throw new BadRequestException("Payment session amount mismatch with order total.");
        }
      }
    } else if (!isSimulation || process.env.NODE_ENV === "production") {
      throw new BadRequestException("Payment session not found for this order.");
    }

    // Verify HMAC SHA-256 signature
    const text = `${body.razorpayOrderId}|${body.razorpayPaymentId}`;
    const generatedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(text)
      .digest("hex");

    const bufA = Buffer.from(generatedSignature);
    const bufB = Buffer.from(body.razorpaySignature || "");
    const isSignatureMatch =
      bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);

    const allowDemoShortcut =
      isSimulation &&
      isDevFallbackFlagEnabled() &&
      isPlaceholderSecret &&
      body.razorpaySignature === "demo_verified";

    const isMatch = isSignatureMatch || allowDemoShortcut;

    if (!isMatch) {
      throw new UnauthorizedException("Invalid payment signature verification.");
    }

    if (this.prisma.isConnected) {
      // Transition order payment to paid
      await this.prisma.order.update({
        where: { id: body.orderId },
        data: { paymentStatus: "paid" },
      });

      // Update payment record
      await this.prisma.payment.updateMany({
        where: { orderId: body.orderId },
        data: {
          gatewayPaymentId: body.razorpayPaymentId,
          gatewaySignature: body.razorpaySignature,
          status: "paid",
        },
      });

      // Commit inventory reservation into permanent deduction
      await this.inventoryService.commitReservation(body.orderId);
    }

    this.logger.log(`Payment verified for order ${body.orderId}. Inventory reservation committed.`);
    return { success: true, orderId: body.orderId };
  }

  async processWebhook(signature: string, rawBody: Buffer | string) {
    const isSimulation = isPaymentSimulationEnabled(
      this.configService,
      this.prisma.isConnected,
    );
    const rawWebhookSecret = this.configService.get<string>("RAZORPAY_WEBHOOK_SECRET");
    const isPlaceholderWebhookSecret =
      !rawWebhookSecret ||
      rawWebhookSecret.trim() === "" ||
      rawWebhookSecret.trim() === "rzp_webhook_secret_placeholder";

    if ((!isSimulation || process.env.NODE_ENV === "production") && isPlaceholderWebhookSecret) {
      throw new UnauthorizedException("Invalid or unconfigured Razorpay webhook secret.");
    }

    const webhookSecret = isPlaceholderWebhookSecret
      ? "rzp_webhook_secret_placeholder"
      : rawWebhookSecret.trim();

    const rawBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf-8");

    if (!signature || signature.trim() === "") {
      throw new UnauthorizedException("Missing Razorpay webhook signature");
    }

    // Verify HMAC SHA-256 over exact raw bytes
    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBuffer)
      .digest("hex");

    const bufExp = Buffer.from(expectedSignature);
    const bufSig = Buffer.from(signature.trim());
    const signatureMatches =
      bufExp.length === bufSig.length && crypto.timingSafeEqual(bufExp, bufSig);

    if (isSimulation && isDevFallbackFlagEnabled()) {
      if (!isPlaceholderWebhookSecret && !signatureMatches) {
        throw new UnauthorizedException("Invalid webhook signature");
      }
    } else {
      // In production or non-simulation, invalid or missing signature ALWAYS throws
      if (!signatureMatches) {
        throw new UnauthorizedException("Invalid webhook signature");
      }
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBuffer.toString("utf-8"));
    } catch {
      throw new BadRequestException("Malformed JSON payload in webhook body");
    }

    const event = payload.event;
    const eventId = payload.event_id || payload.id;
    if (!eventId || typeof eventId !== "string" || eventId.trim() === "") {
      throw new BadRequestException("Webhook payload missing event identifier.");
    }
    this.logger.log(`Received Razorpay webhook event: ${event} (Event ID: ${eventId})`);

    // Idempotency check via PaymentEvent table
    if (this.prisma.isConnected) {
      const existingEvent = await this.prisma.paymentEvent.findUnique({
        where: { id: eventId },
      });
      if (existingEvent) {
        this.logger.log(`Duplicate webhook event ${eventId} ignored (idempotent).`);
        return { received: true, idempotent: true, eventId };
      }
    }

    if (event === "payment.captured" && this.prisma.isConnected) {
      const paymentEntity = payload.payload?.payment?.entity;
      if (!paymentEntity) {
        throw new BadRequestException("Missing payment entity in payment.captured webhook.");
      }
      if (paymentEntity.status !== "captured") {
        throw new BadRequestException(`Expected captured status, got '${paymentEntity.status}'.`);
      }
      if (paymentEntity.currency !== "INR") {
        throw new BadRequestException(`Unsupported currency '${paymentEntity.currency}'. Expected INR.`);
      }

      const gatewayOrderId = paymentEntity.order_id;
      const notesOrderId = paymentEntity.notes?.orderId;
      const paymentId = paymentEntity.id;

      let paymentRecord = gatewayOrderId
        ? await this.prisma.payment.findFirst({ where: { gatewayOrderId } })
        : null;
      if (!paymentRecord && notesOrderId) {
        paymentRecord = await this.prisma.payment.findFirst({ where: { orderId: notesOrderId } });
      }

      const orderId = paymentRecord?.orderId || notesOrderId;
      if (!orderId) {
        throw new BadRequestException("Webhook payment event cannot be matched to an order.");
      }

      if (
        paymentRecord?.gatewayOrderId &&
        gatewayOrderId &&
        paymentRecord.gatewayOrderId !== gatewayOrderId
      ) {
        throw new BadRequestException("Gateway order ID mismatch on captured payment webhook.");
      }

      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
      });
      if (!order) {
        throw new BadRequestException(`Order ${orderId} not found.`);
      }

      const expectedPaise = Math.round(Number(order.grandTotal) * 100);
      const actualPaise = Number(paymentEntity.amount);
      if (!Number.isFinite(actualPaise) || actualPaise !== expectedPaise) {
        throw new BadRequestException(
          `Webhook payment amount mismatch: expected ${expectedPaise} paise, got ${paymentEntity.amount}.`,
        );
      }

      await this.prisma.paymentEvent.create({
        data: {
          id: eventId,
          paymentId: paymentRecord?.id ?? null,
          eventType: event,
          rawPayload: payload,
        },
      });

      await this.prisma.order.update({
        where: { id: orderId },
        data: { paymentStatus: "paid" },
      });

      if (paymentId) {
        await this.prisma.payment.updateMany({
          where: { orderId },
          data: {
            gatewayPaymentId: paymentId,
            ...(gatewayOrderId ? { gatewayOrderId } : {}),
            status: "paid",
          },
        });
      }

      await this.inventoryService.commitReservation(orderId);
    } else if (event === "payment.failed" && this.prisma.isConnected) {
      const paymentEntity = payload.payload?.payment?.entity;
      const gatewayOrderId = paymentEntity?.order_id;
      const notesOrderId = paymentEntity?.notes?.orderId;

      let paymentRecord = gatewayOrderId
        ? await this.prisma.payment.findFirst({ where: { gatewayOrderId } })
        : null;
      if (!paymentRecord && notesOrderId) {
        paymentRecord = await this.prisma.payment.findFirst({ where: { orderId: notesOrderId } });
      }
      const orderId = paymentRecord?.orderId || notesOrderId;

      await this.prisma.paymentEvent.create({
        data: {
          id: eventId,
          paymentId: paymentRecord?.id ?? null,
          eventType: event,
          rawPayload: payload,
        },
      });

      if (orderId) {
        const order = await this.prisma.order.findUnique({ where: { id: orderId } });
        if (order && order.paymentStatus !== "paid" && order.paymentStatus !== "refunded") {
          await this.prisma.order.update({
            where: { id: orderId },
            data: { paymentStatus: "failed" },
          });
          await this.prisma.payment.updateMany({
            where: { orderId, status: { not: "paid" } },
            data: {
              ...(paymentEntity?.id ? { gatewayPaymentId: paymentEntity.id } : {}),
              status: "failed",
            },
          });
          await this.inventoryService.releaseReservation(orderId);
        }
      }
    } else if ((event === "refund.processed" || event === "refund.created") && this.prisma.isConnected) {
      const refundEntity = payload.payload?.refund?.entity;
      const paymentId = refundEntity?.payment_id;
      const notesOrderId = refundEntity?.notes?.orderId;

      let paymentRecord = paymentId
        ? await this.prisma.payment.findFirst({ where: { gatewayPaymentId: paymentId } })
        : null;
      if (!paymentRecord && notesOrderId) {
        paymentRecord = await this.prisma.payment.findFirst({ where: { orderId: notesOrderId } });
      }
      const orderId = paymentRecord?.orderId || notesOrderId;

      await this.prisma.paymentEvent.create({
        data: {
          id: eventId,
          paymentId: paymentRecord?.id ?? null,
          eventType: event,
          rawPayload: payload,
        },
      });

      if (orderId) {
        const order = await this.prisma.order.findUnique({ where: { id: orderId } });
        if (order) {
          const refundStatus = event === "refund.processed" ? "PROCESSED" : "APPROVED";
          const refundAmount =
            refundEntity?.amount != null ? Number(refundEntity.amount) / 100 : Number(order.grandTotal);
          const gatewayRefundId = refundEntity?.id;

          const existingRefund = gatewayRefundId
            ? await this.prisma.refund.findFirst({ where: { gatewayRefundId } })
            : null;

          if (existingRefund) {
            await this.prisma.refund.update({
              where: { id: existingRefund.id },
              data: { status: refundStatus },
            });
          } else {
            await this.prisma.refund.create({
              data: {
                orderId,
                amount: refundAmount,
                reason: refundEntity?.notes?.reason || "Razorpay gateway refund",
                status: refundStatus,
                gatewayRefundId,
              },
            });
          }

          if (event === "refund.processed") {
            await this.prisma.order.update({
              where: { id: orderId },
              data: { paymentStatus: "refunded" },
            });
            await this.prisma.payment.updateMany({
              where: { orderId },
              data: { status: "refunded" },
            });
          }
        }
      }
    } else if (this.prisma.isConnected) {
      await this.prisma.paymentEvent.create({
        data: {
          id: eventId,
          paymentId: null,
          eventType: event || "unknown",
          rawPayload: payload,
        },
      });
    }

    return { received: true, eventId };
  }
}
