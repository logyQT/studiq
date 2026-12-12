import { requireSharedSpace } from '@/lib/space';

export default async function AppReportsLayout({ children }: { children: React.ReactNode }) {
  await requireSharedSpace();
  return children;
}
