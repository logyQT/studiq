/**
 * Saves a body as a file. The anchor is attached while it is clicked and the object URL is
 * revoked on a later task, because Firefox and Safari cancel a download whose URL disappears
 * (or whose anchor was never in the document) before the browser has started it.
 */
export function download(filename: string, body: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  // Both the anchor and its URL outlive the click: a download that has not started yet is
  // cancelled when either disappears.
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 0);
}

/**
 * Saves a successful file response under the name of its `Content-Disposition`, or `fallback`.
 * The body is read as a blob, not text: `res.text()` decodes UTF-8 and drops the leading BOM,
 * and Excel then renders Polish characters as mojibake.
 */
export async function downloadResponse(res: Response, fallback: string) {
  const filename =
    /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallback;
  download(filename, await res.blob(), res.headers.get('Content-Type') ?? 'text/plain');
}
