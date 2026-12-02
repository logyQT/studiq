import { describe, expect, it } from 'vitest';
import {
  applicationDocument,
  marketingDocument,
  planOffers,
  serializeJsonLd,
  type JsonLdDocument,
  type JsonLdNode,
  type OfferPlan,
} from '@/lib/structured-data';

const SITE = 'https://studiq.test';

const CATALOGUE: OfferPlan[] = [
  { name: 'Start', priceMonthly: 0, currency: 'PLN' },
  { name: 'Student', priceMonthly: 1999, currency: 'PLN' },
  { name: 'Roczny', priceMonthly: 4900, currency: 'PLN' },
];

function nodesOfType(document: JsonLdDocument, type: string): JsonLdNode[] {
  return document['@graph'].filter((node) => node['@type'] === type);
}

function singleApplication(document: JsonLdDocument): JsonLdNode {
  const nodes = nodesOfType(document, 'SoftwareApplication');
  expect(nodes).toHaveLength(1);
  return nodes[0]!;
}

describe('marketingDocument', () => {
  it('prints one Organization and one WebSite node from the site origin', () => {
    const document = marketingDocument(SITE);

    expect(document['@context']).toBe('https://schema.org');
    expect(document['@graph'].map((node) => node['@type'])).toEqual(['Organization', 'WebSite']);
  });

  it('builds the publisher URL and logo from the argument, never the environment', () => {
    const organization = nodesOfType(marketingDocument(SITE), 'Organization')[0]!;

    expect(organization.url).toBe(SITE);
    expect(organization.logo).toBe(`${SITE}/apple-icon.png`);
  });
});

describe('applicationDocument', () => {
  it('prints one Web application node with absolute URLs and the publisher link', () => {
    const node = singleApplication(applicationDocument(SITE));

    expect(node.url).toBe(SITE);
    expect(node.applicationCategory).toBe('EducationalApplication');
    expect(node.operatingSystem).toBe('Web');
    expect(node.publisher).toEqual({ '@id': `${SITE}/#organization` });
  });

  it('prints no offers key when no catalogue is passed', () => {
    const node = singleApplication(applicationDocument(SITE));

    expect('offers' in node).toBe(false);
  });

  it('prints no offers key for a failed catalogue read', () => {
    const node = singleApplication(applicationDocument(SITE, null));

    expect('offers' in node).toBe(false);
  });

  it('prints no offers key for an empty catalogue', () => {
    const node = singleApplication(applicationDocument(SITE, []));

    expect('offers' in node).toBe(false);
  });
});

describe('planOffers', () => {
  it('prints one Offer per active plan, in major units', () => {
    const offers = planOffers(CATALOGUE).filter((offer) => offer['@type'] === 'Offer');

    expect(offers).toEqual([
      { '@type': 'Offer', name: 'Start', price: '0', priceCurrency: 'PLN' },
      { '@type': 'Offer', name: 'Student', price: '19.99', priceCurrency: 'PLN' },
      { '@type': 'Offer', name: 'Roczny', price: '49', priceCurrency: 'PLN' },
    ]);
  });

  it('closes a single-currency ladder with one AggregateOffer over the same rows', () => {
    const aggregates = planOffers(CATALOGUE).filter((offer) => offer['@type'] === 'AggregateOffer');

    expect(aggregates).toEqual([
      {
        '@type': 'AggregateOffer',
        priceCurrency: 'PLN',
        lowPrice: '0',
        highPrice: '49',
        offerCount: 3,
      },
    ]);
  });

  it('keeps one AggregateOffer per currency, so a range never spans two units', () => {
    const offers: OfferPlan[] = [
      { name: 'Start', priceMonthly: 0, currency: 'PLN' },
      { name: 'Student', priceMonthly: 1999, currency: 'PLN' },
      { name: 'Erasmus', priceMonthly: 499, currency: 'EUR' },
    ];

    const aggregates = planOffers(offers).filter((offer) => offer['@type'] === 'AggregateOffer');

    expect(aggregates).toEqual([
      {
        '@type': 'AggregateOffer',
        priceCurrency: 'PLN',
        lowPrice: '0',
        highPrice: '19.99',
        offerCount: 2,
      },
      {
        '@type': 'AggregateOffer',
        priceCurrency: 'EUR',
        lowPrice: '4.99',
        highPrice: '4.99',
        offerCount: 1,
      },
    ]);
  });

  it('returns no rows for an absent catalogue', () => {
    expect(planOffers(undefined)).toEqual([]);
    expect(planOffers(null)).toEqual([]);
  });
});

describe('serializeJsonLd', () => {
  it('escapes every <, so a plan name cannot close the script element', () => {
    const hostile: OfferPlan = {
      name: 'Zestaw </script><script>alert(1)</script>',
      priceMonthly: 1999,
      currency: 'PLN',
    };

    const body = serializeJsonLd(applicationDocument(SITE, [hostile]));

    expect(body).not.toContain('<');
    expect(JSON.parse(body)).toEqual(applicationDocument(SITE, [hostile]));
  });

  it('keeps the escaped document equal to the unescaped one after parsing', () => {
    const body = serializeJsonLd(marketingDocument(SITE));

    expect(body).not.toContain('<');
    expect(JSON.parse(body)).toEqual(marketingDocument(SITE));
  });
});
