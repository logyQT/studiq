/**
 * Typed schema.org documents for the marketing pages.
 *
 * Every builder is pure: the site origin arrives as an argument, so a test pins
 * each URL without reading the environment, and the pages are the only place
 * that calls `getSiteUrl()`.
 */
const SCHEMA_ORG = 'https://schema.org';
const SITE_NAME = 'StudiQ';

export interface JsonLdNode {
  '@type': string;
  [key: string]: unknown;
}

export interface JsonLdDocument {
  '@context': typeof SCHEMA_ORG;
  '@graph': JsonLdNode[];
}

/**
 * The plan fields an offer prints. `PlanInfo` satisfies this structurally, so
 * the catalogue read needs no conversion.
 */
export interface OfferPlan {
  name: string;
  priceMonthly: number;
  currency: string;
}

function organizationNode(siteUrl: string): JsonLdNode {
  return {
    '@type': 'Organization',
    '@id': `${siteUrl}/#organization`,
    name: SITE_NAME,
    url: siteUrl,
    logo: `${siteUrl}/apple-icon.png`,
  };
}

function websiteNode(siteUrl: string): JsonLdNode {
  return {
    '@type': 'WebSite',
    '@id': `${siteUrl}/#website`,
    name: SITE_NAME,
    url: siteUrl,
    publisher: { '@id': `${siteUrl}/#organization` },
  };
}

/**
 * The publisher block every marketing page carries. One numbered node per type:
 * a page that also renders an application document links back to this one by
 * `@id` instead of repeating it.
 */
export function marketingDocument(siteUrl: string): JsonLdDocument {
  return {
    '@context': SCHEMA_ORG,
    '@graph': [organizationNode(siteUrl), websiteNode(siteUrl)],
  };
}

/** Prices live in minor units; the pages divide by 100 (`plan-card.tsx`). */
function priceString(minorUnits: number): string {
  return String(minorUnits / 100);
}

/**
 * One `Offer` per active plan, then one `AggregateOffer` per currency in that
 * set. A mixed-currency catalogue gets one range per unit of account, because a
 * single low/high pair spanning złoty and euro would state a range no buyer can
 * pay.
 *
 * An absent or empty catalogue returns no offers: a failed read must not leave
 * invented or stale prices in the markup.
 */
export function planOffers(plans: readonly OfferPlan[] | null | undefined): JsonLdNode[] {
  if (!plans || plans.length === 0) return [];

  const offers: JsonLdNode[] = plans.map((plan) => ({
    '@type': 'Offer',
    name: plan.name,
    price: priceString(plan.priceMonthly),
    priceCurrency: plan.currency,
  }));

  const currencies = new Set(plans.map((plan) => plan.currency));
  for (const currency of currencies) {
    const prices = plans
      .filter((plan) => plan.currency === currency)
      .map((plan) => plan.priceMonthly);
    offers.push({
      '@type': 'AggregateOffer',
      priceCurrency: currency,
      lowPrice: priceString(Math.min(...prices)),
      highPrice: priceString(Math.max(...prices)),
      offerCount: prices.length,
    });
  }

  return offers;
}

/**
 * The app document `/`, `/features` and `/pricing` render. `plans` is the same
 * read the page already renders; when it is absent the node carries no
 * `offers` key at all.
 */
export function applicationDocument(
  siteUrl: string,
  plans?: readonly OfferPlan[] | null,
): JsonLdDocument {
  const node: JsonLdNode = {
    '@type': 'SoftwareApplication',
    '@id': `${siteUrl}/#software`,
    name: SITE_NAME,
    url: siteUrl,
    applicationCategory: 'EducationalApplication',
    operatingSystem: 'Web',
    publisher: { '@id': `${siteUrl}/#organization` },
  };

  const offers = planOffers(plans);
  if (offers.length > 0) node.offers = offers;

  return { '@context': SCHEMA_ORG, '@graph': [node] };
}

/**
 * The script body. Every `<` becomes `\u003c`, so a plan name that holds
 * `</script>` cannot close the element the document sits in. Nothing else needs
 * escaping: the payload is JSON, never evaluated.
 */
export function serializeJsonLd(document: JsonLdDocument): string {
  return JSON.stringify(document).replaceAll('<', '\\u003c');
}
