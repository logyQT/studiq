/**
 * Fetch and HTTP-client instrumentation name a span after the full request URL,
 * so Supabase REST calls put UUIDs, timestamps and select lists into the span
 * name. Tempo builds one span-metric series per distinct name, and one staging
 * day held 1,734 of them. Reduce those names to the route.
 *
 * Anything that is not a `fetch`/`http` span naming a Supabase URL is returned
 * unchanged: the caller decides whether a rename is safe, this function never
 * throws.
 */

const HTTP_SPAN_NAME = /^(?:fetch|http) ([A-Z]+) (https?:\/\/\S+)$/;

const SUPABASE_HOST_SUFFIX = '.supabase.co';

/** `/rest/v1/rpc/<fn>`, `/rest/v1/<table>`, `/auth/v1/<segment>`, nothing else. */
function servicePath(segments: string[]): string {
  const [service, version] = segments;
  if (service === 'rest' && version === 'v1') {
    // RPC argument names and values live in the body, so the function name is
    // the whole route.
    if (segments[2] === 'rpc' && segments[3]) return `/rest/v1/rpc/${segments[3]}`;
    if (segments[2]) return `/rest/v1/${segments[2]}`;
    return '/rest/v1';
  }
  if (service === 'auth' && version === 'v1') {
    return segments[2] ? `/auth/v1/${segments[2]}` : '/auth/v1';
  }
  if (service === 'storage' && version === 'v1') {
    // Bucket, object id and file path are per-request values; keep the service
    // route (`object`, `bucket`, `render`) so the metric stays truthful.
    return segments[2] ? `/storage/v1/${segments[2]}` : '/storage/v1';
  }
  return `/${segments.slice(0, 3).join('/')}`;
}

export function normalizeHttpSpanName(name: string): string {
  const match = HTTP_SPAN_NAME.exec(name);
  if (!match) return name;

  // The pattern requires both groups; `String` keeps the read total without a
  // guard for an impossible missing group.
  const method = String(match[1]);
  const url = String(match[2]);

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return name;
  }

  if (!parsed.hostname.endsWith(SUPABASE_HOST_SUFFIX)) return name;

  const segments = parsed.pathname.split('/').filter(Boolean);
  return `${method} ${servicePath(segments)}`;
}
