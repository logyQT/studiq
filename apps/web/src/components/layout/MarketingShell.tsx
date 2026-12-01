import { getSiteUrl } from '@studiq/server/lib/site-url';
import { Footer } from '@/components/layout/Footer';
import { Navbar } from '@/components/layout/Navbar';
import { JsonLd } from '@/components/shared/json-ld';
import { marketingDocument } from '@/lib/structured-data';

interface MarketingShellProps {
  children: React.ReactNode;
}

/*
 * Marketing sections own their own container and block padding, because a
 * full-bleed band has to escape a max-width wrapper to exist. MainLayout keeps
 * the constrained column for the prose pages (/status, /privacy, /terms).
 */
export function MarketingShell({ children }: MarketingShellProps) {
  return (
    <div className="relative flex min-h-screen flex-col bg-paper-grain">
      {/* Only the pages that sell or describe the product use this shell, so the
          publisher block has no application route to leak into. */}
      <JsonLd data={marketingDocument(getSiteUrl())} />
      <Navbar />
      <main className="flex-1">{children}</main>
      <Footer />
    </div>
  );
}
