import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

const STATUS_ERROR_LABELS: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'Bad Request',
  [HttpStatus.UNAUTHORIZED]: 'Unauthorized',
  [HttpStatus.FORBIDDEN]: 'Forbidden',
  [HttpStatus.NOT_FOUND]: 'Not Found',
  [HttpStatus.CONFLICT]: 'Conflict',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'Unprocessable Entity',
  [HttpStatus.TOO_MANY_REQUESTS]: 'Too Many Requests',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'Service Unavailable',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'Internal Server Error',
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : null;

    const errorLabel = STATUS_ERROR_LABELS[status] ?? 'Internal Server Error';

    let message = 'An unexpected error occurred. Please try again.';
    let error = errorLabel;

    if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
      const resObj = exceptionResponse as Record<string, any>;
      message = Array.isArray(resObj.message) ? resObj.message.join(', ') : resObj.message || message;
      error = resObj.error || errorLabel;
    } else if (typeof exceptionResponse === 'string') {
      message = exceptionResponse;
    }

    const cleanPath = request.url ? request.url.split('?')[0] : '';
    const serverMessage = exception instanceof Error ? exception.message : message;

    // Log error securely server-side without leaking raw internal errors or sensitive query PII
    if (status >= 500) {
      this.logger.error(`[${request.method}] ${cleanPath} - ${status} - ${serverMessage}`, (exception as any)?.stack);
    } else {
      this.logger.warn(`[${request.method}] ${cleanPath} - ${status} - ${serverMessage}`);
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      error,
      message,
      timestamp: new Date().toISOString(),
      path: cleanPath,
    });
  }
}
