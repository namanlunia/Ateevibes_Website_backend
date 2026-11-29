import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  Logger,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import * as bcrypt from "bcryptjs";
import { Role } from "@ateevibes/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { LoginDto, RefreshTokenDto } from "./dto/login.dto";
import { SignupDto } from "./dto/signup.dto";
import { isAuthFallbackEnabled } from "../../common/mock-mode";
import { getRequiredSecret } from "../../config/required-env";

interface FailedLoginRecord {
  attempts: number;
  lockedUntil?: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private failedLoginAttempts = new Map<string, FailedLoginRecord>();

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  private async checkLockout(email: string) {
    const loginAttemptModel = (this.prisma as any).loginAttempt;
    if (this.prisma.isConnected && loginAttemptModel) {
      const row = await loginAttemptModel.findUnique({ where: { email } });
      if (row?.lockedUntil) {
        if (Date.now() < new Date(row.lockedUntil).getTime()) {
          throw new UnauthorizedException(
            "Too many failed login attempts. Please try again later.",
          );
        }
        await loginAttemptModel.delete({ where: { email } }).catch(() => undefined);
      }
      return;
    }

    const record = this.failedLoginAttempts.get(email);
    if (record && record.lockedUntil) {
      if (Date.now() < record.lockedUntil) {
        throw new UnauthorizedException(
          "Too many failed login attempts. Please try again later.",
        );
      } else {
        this.failedLoginAttempts.delete(email);
      }
    }
  }

  private async recordFailedLogin(email: string) {
    const loginAttemptModel = (this.prisma as any).loginAttempt;
    if (this.prisma.isConnected && loginAttemptModel) {
      const existing = await loginAttemptModel.findUnique({ where: { email } });
      const attempts = (existing?.attempts ?? 0) + 1;
      const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
      if (lockedUntil) {
        this.logger.warn(`Email ${email} locked out after ${attempts} consecutive failed login attempts.`);
      }
      await loginAttemptModel.upsert({
        where: { email },
        create: { email, attempts, lockedUntil },
        update: { attempts, lockedUntil },
      });
      return;
    }

    const record = this.failedLoginAttempts.get(email) || { attempts: 0 };
    record.attempts += 1;
    if (record.attempts >= 5) {
      record.lockedUntil = Date.now() + 15 * 60 * 1000;
      this.logger.warn(`Email ${email} locked out after 5 consecutive failed login attempts.`);
    }
    this.failedLoginAttempts.set(email, record);

    if (this.failedLoginAttempts.size > 5000) {
      const now = Date.now();
      for (const [k, v] of this.failedLoginAttempts.entries()) {
        if (v.lockedUntil && v.lockedUntil < now) {
          this.failedLoginAttempts.delete(k);
        }
      }
    }
  }

  private async recordSuccessfulLogin(email: string) {
    const loginAttemptModel = (this.prisma as any).loginAttempt;
    if (this.prisma.isConnected && loginAttemptModel) {
      await loginAttemptModel.delete({ where: { email } }).catch(() => undefined);
    }
    this.failedLoginAttempts.delete(email);
  }

  resetFailedLoginsForTesting() {
    this.failedLoginAttempts.clear();
  }

  async adminLogin(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    await this.checkLockout(email);

    const fallbackAllowed = isAuthFallbackEnabled({ prismaConnected: this.prisma.isConnected });
    const fallbackEmail = (this.configService.get<string>("ADMIN_EMAIL") || "admin@ateevibes.com").toLowerCase();
    const fallbackPassword = this.configService.get<string>("ADMIN_PASSWORD") || "CHANGE_ME_DEV_BOOTSTRAP_PASSWORD_14";

    if (!this.prisma.isConnected) {
      if (fallbackAllowed && email === fallbackEmail && dto.password === fallbackPassword) {
        await this.recordSuccessfulLogin(email);
        return this.generateTokens({
          id: "admin-owner-default",
          email: fallbackEmail,
          name: "Ateevibes Owner",
          role: Role.OWNER,
        });
      }
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Database offline and credentials do not match bootstrap fallback.");
    }

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.isActive) {
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Invalid credentials.");
    }

    if (user.role === Role.CUSTOMER) {
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Customer accounts cannot access the admin platform.");
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatches) {
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Invalid credentials.");
    }

    await this.recordSuccessfulLogin(email);

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    // Record audit log
    await this.prisma.auditLog
      .create({
        data: {
          actorId: user.id,
          actorEmail: user.email,
          action: "ADMIN_LOGIN",
          entityType: "AUTH",
          details: { timestamp: new Date().toISOString() },
        },
      })
      .catch(() => null);

    return this.generateTokens(user);
  }

  async customerLogin(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    await this.checkLockout(email);

    const fallbackAllowed = isAuthFallbackEnabled({ prismaConnected: this.prisma.isConnected });

    if (!this.prisma.isConnected) {
      if (fallbackAllowed) {
        await this.recordSuccessfulLogin(email);
        return this.generateTokens({
          id: "cust-demo-1",
          email,
          name: "Ateevibes Member",
          role: Role.CUSTOMER,
        });
      }
      throw new UnauthorizedException("Database offline.");
    }

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.isActive) {
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Invalid email or password.");
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatches) {
      await this.recordFailedLogin(email);
      throw new UnauthorizedException("Invalid email or password.");
    }

    await this.recordSuccessfulLogin(email);

    return this.generateTokens({
      id: user.id,
      email: user.email,
      name: user.name,
      role: Role.CUSTOMER,
    });
  }

  async customerSignup(dto: SignupDto) {
    const email = dto.email.trim().toLowerCase();
    const fallbackAllowed = isAuthFallbackEnabled({ prismaConnected: this.prisma.isConnected });

    if (!this.prisma.isConnected) {
      if (fallbackAllowed) {
        return this.generateTokens({
          id: `cust-${Date.now()}`,
          email,
          name: dto.name.trim(),
          role: Role.CUSTOMER,
        });
      }
      throw new BadRequestException("Database offline.");
    }

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException("An account with this email already exists.");
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: dto.name.trim(),
        phone: dto.phone?.trim(),
        role: Role.CUSTOMER,
        isActive: true,
      },
    });

    await this.prisma.customerProfile
      .create({
        data: {
          email: user.email,
          name: user.name,
          phone: user.phone,
        },
      })
      .catch(() => null);

    return this.generateTokens({
      id: user.id,
      email: user.email,
      name: user.name,
      role: Role.CUSTOMER,
    });
  }

  async refreshToken(dto: RefreshTokenDto) {
    try {
      const refreshSecret = getRequiredSecret(
        this.configService,
        "JWT_REFRESH_SECRET",
        undefined,
      );
      const payload = this.jwtService.verify(dto.refreshToken, {
        secret: refreshSecret,
        audience: "ateevibes:user",
        issuer: "ateevibes-api",
      });
      if (payload?.tokenType === "access") {
        throw new UnauthorizedException("Invalid refresh token type.");
      }

      if (!this.prisma.isConnected) {
        const fallbackAllowed = isAuthFallbackEnabled({ prismaConnected: false });
        if (fallbackAllowed) {
          return this.generateTokens({
            id: payload.sub,
            email: payload.email,
            name: payload.name,
            role: payload.role,
          });
        }
        throw new UnauthorizedException("Database offline.");
      }

      const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
      if (!user || !user.isActive) {
        throw new UnauthorizedException("Invalid session.");
      }

      return this.generateTokens({
        id: user.id,
        email: user.email,
        name: user.name,
        role: payload.role === Role.CUSTOMER ? Role.CUSTOMER : user.role,
      });
    } catch {
      throw new UnauthorizedException("Refresh token is invalid or expired.");
    }
  }

  async getProfile(userId: string) {
    if (!this.prisma.isConnected) {
      const fallbackAllowed = isAuthFallbackEnabled({ prismaConnected: false });
      if (fallbackAllowed) {
        return {
          id: userId,
          email: "admin@ateevibes.com",
          name: "Ateevibes Owner",
          role: Role.OWNER,
        };
      }
      throw new UnauthorizedException("Database offline.");
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });

    if (!user) throw new UnauthorizedException("User not found.");
    return user;
  }

  private async generateTokens(user: { id: string; email: string; name: string; role: Role | string }) {
    const basePayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    };

    const accessToken = this.jwtService.sign(
      { ...basePayload, tokenType: "access" },
      {
        expiresIn: this.configService.get("JWT_EXPIRES_IN") || "1d",
        audience: "ateevibes:user",
        issuer: "ateevibes-api",
      },
    );

    const refreshSecret = getRequiredSecret(
      this.configService,
      "JWT_REFRESH_SECRET",
      undefined,
    );

    const refreshToken = this.jwtService.sign(
      { ...basePayload, tokenType: "refresh" },
      {
        secret: refreshSecret,
        expiresIn: this.configService.get("JWT_REFRESH_EXPIRES_IN") || "7d",
        audience: "ateevibes:user",
        issuer: "ateevibes-api",
      },
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }
}
