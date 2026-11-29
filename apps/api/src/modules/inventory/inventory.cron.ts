import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InventoryService } from "./inventory.service";
import { PrismaService } from "../../prisma/prisma.service";

const EXPIRY_CRON_ADVISORY_LOCK_KEY = 74829101;

@Injectable()
export class InventoryCron {
  private readonly logger = new Logger(InventoryCron.name);

  constructor(
    private readonly inventoryService: InventoryService,
    private readonly prisma?: PrismaService,
  ) {}

  @Cron("*/5 * * * *")
  async handleExpiredReservationsCron() {
    const canLock =
      this.prisma?.isConnected && typeof (this.prisma as any).$queryRaw === "function";
    if (!canLock) {
      return;
    }

    let lockAcquired = false;
    try {
      const rows = await (this.prisma as any).$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_lock(${EXPIRY_CRON_ADVISORY_LOCK_KEY}) AS locked
      `;
      lockAcquired = Boolean(rows?.[0]?.locked);
      if (!lockAcquired) {
        return;
      }

      const result = await this.inventoryService.releaseExpiredReservations();
      if (result && result.released > 0) {
        this.logger.log(`Inventory cron auto-released ${result.released} expired reservations.`);
      }
    } catch (err: any) {
      this.logger.error(`Failed to release expired reservations: ${err.message}`, err.stack);
    } finally {
      if (lockAcquired) {
        await (this.prisma as any).$queryRaw`
          SELECT pg_advisory_unlock(${EXPIRY_CRON_ADVISORY_LOCK_KEY})
        `.catch(() => undefined);
      }
    }
  }
}
