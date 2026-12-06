/**
 * PostgREST `.in()` values travel in the request URL, and the gateway refuses a
 * request line that is too long (431). An organization with 1,155 learners put
 * about 52 KB of UUIDs into one filter and the endpoint answered 500 (#1780).
 *
 * Ids therefore go in bounded chunks. 100 quoted UUIDs are about 4.5 KB, well
 * under the limit, and the same value `gradable-questions.ts` already uses.
 */
export const ID_CHUNK = 100;

/** `ids` split into lists of at most `ID_CHUNK`; empty input gives no lists. */
export function idChunks<T>(ids: readonly T[]): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    chunks.push(ids.slice(start, start + ID_CHUNK));
  }
  return chunks;
}
