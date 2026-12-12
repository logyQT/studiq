import { requireSharedSpace } from '@/lib/space';

export default async function EduAssignmentsLayout({ children }: { children: React.ReactNode }) {
  await requireSharedSpace();
  return children;
}
