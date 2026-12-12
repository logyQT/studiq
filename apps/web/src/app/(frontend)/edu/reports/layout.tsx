import { requireSharedSpace } from '@/lib/space';

export default async function EduReportsLayout({ children }: { children: React.ReactNode }) {
  await requireSharedSpace();
  return children;
}
