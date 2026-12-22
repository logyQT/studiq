import type { ComponentType } from 'react';

export interface BankDetailClientProps {
  bankId: string;
  initialSearch?: string;
}

export interface BankDetailPageProps {
  params: Promise<{ bankId: string }>;
  searchParams: Promise<{ search?: string | string[] }>;
}

export function createBankDetailPage(Client: ComponentType<BankDetailClientProps>) {
  return async function BankDetailPage(props: BankDetailPageProps) {
    const [{ bankId }, { search }] = await Promise.all([props.params, props.searchParams]);
    // A repeated `?search=` arrives as an array, which names no single search.
    return (
      <Client bankId={bankId} initialSearch={typeof search === 'string' ? search : undefined} />
    );
  };
}
