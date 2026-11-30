import { AppError } from '@studiq/server/lib/errors';
import { requireEntitlement } from '@studiq/server/lib/entitlements';
import { handleApiError, toNextResponse } from '@studiq/server/lib/http-utils';
import { MATERIAL_MAX_BYTES, processMaterial } from '@studiq/server/lib/ai/material';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/** Room for the multipart framing around a file at the cap. */
const FRAMING_BYTES = 64 * 1024;

/**
 * `POST /api/v1/ai/material/upload` with a multipart `file` (#1153): the text of an attached file,
 * for the chat to hand to the model. The file is read in memory and dropped; nothing is stored.
 *
 * A file that cannot be read answers 422 with the reason as a validation code on `file`
 * (`MATERIAL_UNSUPPORTED_TYPE`, `MATERIAL_NOT_TEXT`, `MATERIAL_EMPTY`); one over the cap answers 413.
 */
export async function POST(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    // The same gate as the chat itself: attaching material to a chat the caller cannot use would
    // only spend a request.
    await requireEntitlement(ctx, 'ai.chat');

    // Refuse an oversize request up front, before the body is buffered into a form.
    const contentLength = Number(req.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MATERIAL_MAX_BYTES + FRAMING_BYTES) {
      return handleApiError(new AppError('PAYLOAD_TOO_LARGE'));
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch (error) {
      return handleApiError(error, 'BAD_REQUEST');
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return toNextResponse({ success: false, statusCode: 400, error: 'BAD_REQUEST' });
    }
    if (file.size > MATERIAL_MAX_BYTES) return handleApiError(new AppError('PAYLOAD_TOO_LARGE'));

    const result = processMaterial(file.name, new Uint8Array(await file.arrayBuffer()));
    if ('error' in result) {
      if (result.error === 'TOO_LARGE') return handleApiError(new AppError('PAYLOAD_TOO_LARGE'));
      return toNextResponse({
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', path: ['file'], message: `MATERIAL_${result.error}` }],
      });
    }

    return toNextResponse({
      success: true,
      statusCode: 200,
      data: { name: file.name, content: result.content, length: result.length },
    });
  });
}
