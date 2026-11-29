import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class SettingsService {
  constructor(private prisma: PrismaService) {}

  async getPublicSettings() {
    return {
      storeName: 'Ateevibes',
      tagline: 'Feel the Vibes — Same Print, Different Vibes',
      currency: 'INR',
      freeShippingThreshold: 1499,
      standardShippingFee: 79,
      codFee: 49,
      ateOrigin: 'Mumbai, Maharashtra, India',
      returnPolicy:
        'Returns accepted within 24 hours of delivery for defective, damaged, incorrect, or undelivered items (refunded as store credit coupon valid for 50 days). Size-only exchanges within 48 hours for ₹250 fee (max 1 per order, subject to stock). Sale items final.',
    };
  }

  async getAdminSettings() {
    if (!this.prisma.isConnected) {
      return this.getPublicSettings();
    }

    const settings = await this.prisma.storeSettings.findMany();
    const map: Record<string, string> = {};
    settings.forEach((s) => (map[s.key] = s.value));

    return {
      ...await this.getPublicSettings(),
      ...map,
    };
  }

  async getAuditLogs(limit = 50) {
    if (!this.prisma.isConnected) return [];
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));

    return this.prisma.auditLog.findMany({
      take: safeLimit,
      orderBy: { createdAt: 'desc' },
    });
  }
}
