import { organizationMemberController } from '@studiq/server/controllers/organization-member.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import { type NextRequest, NextResponse } from 'next/server';

function isCsvFile(value: unknown): value is { body: string; filename: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'body' in value &&
    typeof value.body === 'string' &&
    'filename' in value &&
    typeof value.filename === 'string'
  );
}

/** `GET /api/v1/organization/members/export?role=&q=`, for `org.member.manage`. */
export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    const { searchParams } = new URL(req.url);

    const response = await organizationMemberController.exportMembers(ctx, {
      role: searchParams.get('role') ?? undefined,
      search: searchParams.get('q') ?? undefined,
    });
    if (!response.success) return toNextResponse(response);
    if (!isCsvFile(response.data)) {
      return toNextResponse({ success: false, statusCode: 500, error: 'INTERNAL_SERVER' });
    }

    return new NextResponse(response.data.body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${response.data.filename}"`,
        // Personal data of the members: never cache it, never sniff it.
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
