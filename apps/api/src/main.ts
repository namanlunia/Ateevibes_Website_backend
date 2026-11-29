import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
const compression = require('compression');
import helmet from 'helmet';
import { AppModule } from './app.module';
import { PrismaService } from './prisma/prisma.service';
import { isSwaggerEnabled } from './common/mock-mode';
import { validateSecretsOrThrow } from './config/required-env';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  // Respect single reverse-proxy X-Forwarded-For hop for req.ip throttling
  app.set('trust proxy', 1);

  // Default security headers. CSP is disabled so the Swagger UI can load inline scripts
  // and CORP is cross-origin so admin surfaces may embed /uploads static assets.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  // Gzip JSON responses: the storefront catalog list alone drops from ~34 kB to ~7 kB.
  app.use(compression());

  const configService = app.get(ConfigService);
  validateSecretsOrThrow(configService);
  const port = configService.get<number>('PORT') || 3000;
  const apiPrefix = configService.get<string>('API_PREFIX') || 'api/v1';

  // Global prefix
  app.setGlobalPrefix(apiPrefix);

  // CORS configuration
  const isProduction = process.env.NODE_ENV === "production";
  const rawOrigins = configService.get<string>("CORS_ORIGINS");
  const allowedOrigins = rawOrigins
    ? rawOrigins
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean)
    : [];

  if (isProduction && allowedOrigins.length === 0) {
    throw new Error(
      "FATAL: In production, CORS_ORIGINS must be set to a non-empty, comma-separated list of allowed origins."
    );
  }

  const allowAllInDev = !isProduction && allowedOrigins.length === 0;

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, server-to-server)
      if (!origin) {
        return callback(null, true);
      }
      if (allowAllInDev) {
        return callback(null, true);
      }
      // Strict exact allow-list matching against CORS_ORIGINS
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      callback(new Error(`CORS error: Origin '${origin}' is not authorized by CORS_ORIGINS.`));
    },
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    credentials: true,
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Serve static uploaded media safely
  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
    maxAge: '1d',
  });

  // OpenAPI / Swagger Documentation (disabled in production to prevent schema disclosure)
  if (isSwaggerEnabled(process.env.NODE_ENV)) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Ateevibes Commerce Engine API')
      .setDescription(
        'Authoritative REST API for Ateevibes menswear storefront and private admin operations platform.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document, {
      customSiteTitle: 'Ateevibes API Documentation',
    });
  }

  // Launch guard: warn about unconfirmed prices
  try {
    const prisma = app.get(PrismaService);
    if (prisma?.isConnected && typeof prisma.product?.findMany === 'function') {
      const unconfirmed = await prisma.product.findMany({
        where: { priceConfirmed: false },
        select: { id: true, name: true },
      });
      if (unconfirmed.length > 0) {
        const names = unconfirmed.map((p) => `${p.name} (${p.id})`).join(', ');
        logger.warn(
          `LAUNCH GUARD: ${unconfirmed.length} products have unconfirmed prices: [${names}]. Order placement will be blocked in production unless ALLOW_UNCONFIRMED_PRICES=true.`,
        );
      }
    }
  } catch {
    // Non-fatal if prisma is not yet connected
  }

  await app.listen(port);
  logger.log(`Ateevibes Commerce Backend running on: http://localhost:${port}/${apiPrefix}`);
  if (isSwaggerEnabled(process.env.NODE_ENV)) {
    logger.log(`Interactive OpenAPI Documentation at: http://localhost:${port}/api/docs`);
  }
}

bootstrap();
