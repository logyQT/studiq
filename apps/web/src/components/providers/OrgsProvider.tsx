'use client';

import { OrgsContext, useOrgsState } from '@/hooks/use-orgs';

export function OrgsProvider({ children }: { children: React.ReactNode }) {
  return <OrgsContext.Provider value={useOrgsState()}>{children}</OrgsContext.Provider>;
}
