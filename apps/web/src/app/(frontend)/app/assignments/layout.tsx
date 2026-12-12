import { requireSharedSpace } from '@/lib/space';

export default async function AppAssignmentsLayout({ children }: { children: React.ReactNode }) {
  await requireSharedSpace();
  return children;
}
