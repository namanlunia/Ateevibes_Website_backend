import { describe, it, expect } from 'vitest';

describe('CORS Exact Allow-List Policy Tests', () => {
  function createCorsOriginHandler(allowedOriginsStr: string | undefined, isProduction: boolean) {
    const rawOrigins = allowedOriginsStr;
    const allowedOrigins = rawOrigins
      ? rawOrigins
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean)
      : [];

    if (isProduction && allowedOrigins.length === 0) {
      throw new Error(
        'FATAL: In production, CORS_ORIGINS must be set to a non-empty, comma-separated list of allowed origins.',
      );
    }

    const allowAllInDev = !isProduction && allowedOrigins.length === 0;

    return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      if (allowAllInDev) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS error: Origin '${origin}' is not authorized by CORS_ORIGINS.`));
    };
  }

  it('allows explicit origins specified in CORS_ORIGINS', () => {
    const handler = createCorsOriginHandler(
      'https://clothing-rose-three.vercel.app,http://localhost:5173',
      true,
    );

    let allowed = false;
    handler('https://clothing-rose-three.vercel.app', (err, allow) => {
      expect(err).toBeNull();
      allowed = Boolean(allow);
    });
    expect(allowed).toBe(true);
  });

  it('rejects arbitrary *.vercel.app origins not in CORS_ORIGINS', () => {
    const handler = createCorsOriginHandler(
      'https://clothing-rose-three.vercel.app',
      true,
    );

    let errorReceived: Error | null = null;
    handler('https://arbitrary-attacker.vercel.app', (err) => {
      errorReceived = err;
    });
    expect(errorReceived).not.toBeNull();
    expect(errorReceived?.message).toContain('not authorized by CORS_ORIGINS');
  });

  it('throws in production if CORS_ORIGINS is empty or undefined', () => {
    expect(() => createCorsOriginHandler('', true)).toThrow('FATAL: In production, CORS_ORIGINS must be set');
    expect(() => createCorsOriginHandler(undefined, true)).toThrow('FATAL: In production, CORS_ORIGINS must be set');
  });

  it('allows all in dev only if CORS_ORIGINS is not set', () => {
    const handler = createCorsOriginHandler(undefined, false);
    let allowed = false;
    handler('http://random-dev-origin:3000', (err, allow) => {
      expect(err).toBeNull();
      allowed = Boolean(allow);
    });
    expect(allowed).toBe(true);
  });
});
