import { describe, it, expect, vi } from 'vitest';
import {
  ArgumentsHost,
  BadRequestException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';

function createHost() {
  const json = vi.fn();
  const response = { status: vi.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'GET', url: '/api/v1/auth/me' }),
      getNext: () => undefined,
    }),
  } as unknown as ArgumentsHost;
  return { host, response, json };
}

describe('AllExceptionsFilter error envelope', () => {
  it('labels a guard-thrown 401 as Unauthorized instead of Internal Server Error', () => {
    const { host, response, json } = createHost();
    const filter = new AllExceptionsFilter();

    filter.catch(new UnauthorizedException(), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED);
    const body = json.mock.calls[0][0];
    expect(body.statusCode).toBe(401);
    expect(body.error).toBe('Unauthorized');
    expect(body.message).toBe('Unauthorized');
    expect(body.success).toBe(false);
  });

  it('labels string-bodied HttpExceptions by their status code', () => {
    const { host, response, json } = createHost();
    const filter = new AllExceptionsFilter();

    filter.catch(new NotFoundException("Product with slug 'x' not found."), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    const body = json.mock.calls[0][0];
    expect(body.error).toBe('Not Found');
    expect(body.message).toBe("Product with slug 'x' not found.");
  });

  it('joins validation arrays and preserves provided labels', () => {
    const { host, json } = createHost();
    const filter = new AllExceptionsFilter();
    const validationError = new BadRequestException({
      statusCode: HttpStatus.BAD_REQUEST,
      message: ['a must be a string', 'b must be an email'],
      error: 'Bad Request',
    });

    filter.catch(validationError, host);

    const body = json.mock.calls[0][0];
    expect(body.statusCode).toBe(400);
    expect(body.error).toBe('Bad Request');
    expect(body.message).toBe('a must be a string, b must be an email');
  });

  it('falls back to 500 Internal Server Error for non-HTTP errors', () => {
    const { host, response, json } = createHost();
    const filter = new AllExceptionsFilter();

    filter.catch(new Error('boom'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = json.mock.calls[0][0];
    expect(body.error).toBe('Internal Server Error');
    expect(body.message).toBe('An unexpected error occurred. Please try again.');
  });
});
