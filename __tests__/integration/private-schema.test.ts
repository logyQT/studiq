/**
 * The `private` schema holds what is not a client RPC (#1947, ADR-0021): the signed-in and
 * server roles may use it, `anon` may not, and the API does not serve it. The schema and its
 * grants come from `20261219220000_practice_read_scope_and_cards_page.sql`.
 *
 * The privilege check needs `SUPABASE_DB_URL`, which the `integration` job exports.
 */
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const databaseUrl = process.env.SUPABASE_DB_URL;

describe('the private schema', () => {
  it.skipIf(!databaseUrl)('is usable by the signed-in and server roles only', async () => {
    const sql = postgres(databaseUrl!, { max: 1 });
    try {
      const rows = await sql<{ role: string; usage: boolean; create: boolean }[]>`
        select role,
               has_schema_privilege(role, 'private', 'USAGE') as usage,
               has_schema_privilege(role, 'private', 'CREATE') as create
        from unnest(array['anon', 'authenticated', 'service_role']) as role
        order by role
      `;

      expect([...rows]).toEqual([
        { role: 'anon', usage: false, create: false },
        { role: 'authenticated', usage: true, create: false },
        { role: 'service_role', usage: true, create: false },
      ]);
    } finally {
      await sql.end();
    }
  });

  it('is not served by the API, even to the service role', async () => {
    const client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { error } = await client.schema('private').rpc('anything');

    // PostgREST's answer for a schema that is not in `api.schemas`.
    expect(error?.code).toBe('PGRST106');
  });
});
