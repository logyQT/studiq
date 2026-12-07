import type { RequestContext } from '@studiq/authz';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { APP_ERRORS, AppError, type AppErrorCode } from '@studiq/server/lib/errors';
import { error as logError } from '@studiq/server/lib/log';
import { z } from '@studiq/server/lib/zod';
import { NextResponse } from 'next/server';

export function toNextResponse<T>(response: ControllerResponse<T>): NextResponse {
  if (response.success) {
    return NextResponse.json(
      { success: true, ...(response.data !== undefined && { data: response.data }) },
      { status: response.statusCode },
    );
  }

  const body: Record<string, unknown> = {
    success: false,
    error: response.error,
  };

  if (response.details) {
    const zodError = new z.ZodError(response.details);
    body.issues = z.treeifyError(zodError);
  }

  if (response.detail) {
    body.detail = response.detail;
  }

  if (response.errorId) {
    body.errorId = response.errorId;
  }

  // Surface the app error code as a header so withAuth() can log it with the
  // failure without re-reading the response body.
  return NextResponse.json(body, {
    status: response.statusCode,
    headers: { 'x-error-code': response.error },
  });
}

/**
 * `toNextResponse` for a body that can carry a signed URL (a hosted invoice):
 * a shared cache must never store it.
 */
export function toNoStoreNextResponse<T>(response: ControllerResponse<T>): NextResponse {
  const nextResponse = toNextResponse(response);
  nextResponse.headers.set('Cache-Control', 'private, no-store');
  return nextResponse;
}

// eslint-disable-next-line @typescript-eslint/require-await -- async keeps the Promise<NextResponse> contract for await-ing callers.
export async function handleApiError(
  error: unknown,
  fallback: AppErrorCode = 'INTERNAL_SERVER',
  _ctx?: RequestContext,
): Promise<NextResponse> {
  const status = error instanceof AppError ? error.statusCode : APP_ERRORS[fallback].status;

  if (error instanceof AppError) {
    return NextResponse.json(
      {
        success: false,
        error: error.code,
        ...(error.detail ? { detail: error.detail } : {}),
      },
      { status, headers: { 'x-error-code': error.code } },
    );
  }

  logError('Unhandled API error', { error });

  // Same shape as withAuth()'s generic catch and toNextResponse(): the app error
  // *key* (e.g. `BAD_REQUEST`), not APP_ERRORS[...].code, so every response in
  // the API carries one consistent code.
  return NextResponse.json(
    { success: false, error: fallback },
    { status, headers: { 'x-error-code': fallback } },
  );
}
