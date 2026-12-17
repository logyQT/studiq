/**
 * Speed Insights records the address of the page. A query string can carry a
 * secret (`/join?token=…`), so the address leaves the browser without it (#1954).
 */
export function withoutQuery<T extends { url: string }>(event: T): T {
  return { ...event, url: event.url.replace(/[?#].*$/, '') };
}
