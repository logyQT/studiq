import { withPublicTracing } from '@studiq/server/lib/with-public-tracing';
import { createServerClient } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';
import { readVerifiedAuth } from '@/lib/auth-server';

export async function GET(req: NextRequest) {
  return withPublicTracing(req, async () => {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return req.cookies.getAll();
          },
          setAll() {
            // Token refresh handled by middleware — no writes needed here
          },
        },
      },
    );

    const { user, session, claimedAccountType } = await readVerifiedAuth(supabase);
    return NextResponse.json({ success: true, data: { user, session, claimedAccountType } });
  });
}
