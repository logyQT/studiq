import { withPublicTracing } from '@studiq/server/lib/with-public-tracing';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type NextRequest, NextResponse } from 'next/server';
import { readClaimedAccountType } from '@/lib/auth-claim';

/**
 * The verified access-token payload, or `null` when the read fails.
 *
 * A failed read is no answer, never a 500: the response stays a normal `200`
 * and the shell treats the missing claim as a mismatch it can repair by
 * refreshing the session.
 */
async function readTokenClaims(supabase: SupabaseClient): Promise<unknown> {
  try {
    const { data } = await supabase.auth.getClaims();
    return data?.claims ?? null;
  } catch {
    return null;
  }
}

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

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({
        success: true,
        data: { user: null, session: null, claimedAccountType: null },
      });
    }

    const claimedAccountType = readClaimedAccountType(await readTokenClaims(supabase));

    const {
      data: { session },
    } = await supabase.auth.getSession();

    return NextResponse.json({ success: true, data: { user, session, claimedAccountType } });
  });
}
