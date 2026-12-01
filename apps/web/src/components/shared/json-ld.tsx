import { serializeJsonLd, type JsonLdDocument } from '@/lib/structured-data';

/**
 * One `application/ld+json` script. The serializer escapes every `<`, so a
 * catalogue field cannot close this element; the payload is data, not markup.
 */
export function JsonLd({ data }: { data: JsonLdDocument }) {
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger -- JSON in a data script, escaped by serializeJsonLd.
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
