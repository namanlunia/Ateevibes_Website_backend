import { ConfigService } from "@nestjs/config";

export interface ModeContext {
  prismaConnected: boolean;
}

export function isDevFallbackFlagEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ALLOW_DEV_FALLBACKS === "true";
}

export function isAuthFallbackEnabled(ctx: ModeContext): boolean {
  if (!isDevFallbackFlagEnabled()) {
    return false;
  }
  return ctx.prismaConnected === false;
}

export function isPaymentSimulationEnabled(
  config: ConfigService,
  prismaConnected: boolean,
): boolean {
  if (!isDevFallbackFlagEnabled()) {
    return false;
  }
  if (!prismaConnected) {
    return true;
  }
  const keyId = config.get<string>("RAZORPAY_KEY_ID");
  const keySecret = config.get<string>("RAZORPAY_KEY_SECRET");
  return (
    !keyId ||
    keyId === "rzp_test_placeholder" ||
    !keySecret ||
    keySecret === "rzp_secret_placeholder"
  );
}

export function isSwaggerEnabled(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv !== "production";
}
