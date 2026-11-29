import { ConfigService } from "@nestjs/config";

const TEST_JWT_SECRET = "test_jwt_secret_must_be_at_least_32_characters_long_aaaa";
const TEST_JWT_REFRESH_SECRET = "test_jwt_refresh_secret_at_least_32_characters_long_bbbb";

export function validateSecretsOrThrow(
  configService: ConfigService | { get: (key: string) => string | undefined }
): void {
  const isTest = process.env.NODE_ENV === "test";
  if (isTest) return;

  const jwtSecret = configService.get("JWT_SECRET") || process.env.JWT_SECRET;
  const refreshSecret =
    configService.get("JWT_REFRESH_SECRET") || process.env.JWT_REFRESH_SECRET;

  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      "FATAL: JWT_SECRET must be set and be at least 32 characters in length."
    );
  }

  if (!refreshSecret || refreshSecret.length < 32) {
    throw new Error(
      "FATAL: JWT_REFRESH_SECRET must be set and be at least 32 characters in length."
    );
  }

  if (jwtSecret === refreshSecret) {
    throw new Error(
      "FATAL: JWT_SECRET and JWT_REFRESH_SECRET must be distinct and differ from each other."
    );
  }

  if (process.env.NODE_ENV === "production") {
    const allowDevFallbacks =
      configService.get("ALLOW_DEV_FALLBACKS") || process.env.ALLOW_DEV_FALLBACKS;
    if (allowDevFallbacks === "true") {
      throw new Error(
        "FATAL: ALLOW_DEV_FALLBACKS=true is strictly forbidden in production."
      );
    }

    const rzpKeyId = configService.get("RAZORPAY_KEY_ID") || process.env.RAZORPAY_KEY_ID;
    const rzpKeySecret = configService.get("RAZORPAY_KEY_SECRET") || process.env.RAZORPAY_KEY_SECRET;
    const rzpWebhookSecret =
      configService.get("RAZORPAY_WEBHOOK_SECRET") || process.env.RAZORPAY_WEBHOOK_SECRET;

    if (!rzpKeyId || rzpKeyId === "rzp_test_placeholder") {
      throw new Error(
        "FATAL: RAZORPAY_KEY_ID must be set to a live/non-placeholder key in production."
      );
    }
    if (!rzpKeySecret || rzpKeySecret === "rzp_secret_placeholder") {
      throw new Error(
        "FATAL: RAZORPAY_KEY_SECRET must be set to a non-placeholder secret in production."
      );
    }
    if (!rzpWebhookSecret || rzpWebhookSecret === "rzp_webhook_secret_placeholder") {
      throw new Error(
        "FATAL: RAZORPAY_WEBHOOK_SECRET must be set to a non-placeholder secret in production."
      );
    }
  }
}

export function getRequiredSecret(
  configService: ConfigService | { get: (key: string) => string | undefined },
  key: "JWT_SECRET" | "JWT_REFRESH_SECRET" | string,
  devDefault?: string
): string {
  const isTest = process.env.NODE_ENV === "test";
  const val = configService.get(key) || process.env[key];

  if (val && val.trim().length >= 32) {
    return val.trim();
  }

  if (isTest) {
    if (key === "JWT_SECRET") return TEST_JWT_SECRET;
    if (key === "JWT_REFRESH_SECRET") return TEST_JWT_REFRESH_SECRET;
    return devDefault || TEST_JWT_SECRET;
  }

  if (devDefault && devDefault.length >= 32 && process.env.NODE_ENV !== "production") {
    return devDefault;
  }

  throw new Error(
    `FATAL: Missing or insecure ${key}. Must be provided in environment with >= 32 characters.`
  );
}
