import { APP_ERRORS, type AppErrorCode } from '@studiq/server/lib/errors';
import type { ZodIssue } from 'zod';

export type ControllerResponse<T = unknown> =
  | { success: true; statusCode: number; data?: T }
  | {
      success: false;
      statusCode: number;
      error: AppErrorCode;
      details?: ZodIssue[];
      /** A machine-readable reason for the refusal, e.g. `{ scope, window }`. */
      detail?: Record<string, unknown>;
      errorId?: string;
    };

function success<T>(data: T, statusCode = 200): ControllerResponse<T> {
  return { success: true, statusCode, data };
}

function created<T>(data: T): ControllerResponse<T> {
  return { success: true, statusCode: 201, data };
}

function error(
  code: AppErrorCode,
  details?: ZodIssue[],
  detail?: Record<string, unknown>,
): ControllerResponse<never> {
  const statusCode = APP_ERRORS[code].status;
  return {
    success: false,
    statusCode,
    error: code,
    ...(details ? { details } : {}),
    ...(detail ? { detail } : {}),
  };
}

export const controllerResponse = { success, created, error };
