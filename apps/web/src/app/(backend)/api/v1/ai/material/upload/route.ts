import { requireEntitlement } from '@studiq/server/lib/entitlements';
import { AppError } from '@studiq/server/lib/errors';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { MATERIAL_MAX_BYTES, processMaterial } from '@studiq/server/lib/ai/material';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/** Room for the multipart framing around a file at the cap. */
const FRAMING_BYTES = 64 * 1024;

/**
 * The file of the multipart request, or the `AppError` that `withAuth` answers with: 413 when the
 * request is over the cap (judged from `Content-Length` before the body is buffered into a form,
 * and again on the file itself), 400 when it is not a form or carries no file.
 */
async function attachedFile(req: NextRequest): Promise<File> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MATERIAL_MAX_BYTES + FRAMING_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');

  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) throw new AppError('BAD_REQUEST');
  if (file.size > MATERIAL_MAX_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
  return file;
}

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

    const file = await attachedFile(req);
    const result = processMaterial(file.name, new Uint8Array(await file.arrayBuffer()));

    if ('error' in result) {
      if (result.error === 'TOO_LARGE') throw new AppError('PAYLOAD_TOO_LARGE');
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
