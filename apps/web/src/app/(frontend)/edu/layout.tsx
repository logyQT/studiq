import { AppShellRoute } from '@/components/layout/AppShellRoute';
import { readSpace } from '@/lib/space';

const FULL_WIDTH_ROUTES = ['/edu/ai'];

export default async function EduLayout({ children }: { children: React.ReactNode }) {
  const space = await readSpace();

  return (
    <AppShellRoute
      area="/edu"
      space={space}
      fullWidthRoutes={FULL_WIDTH_ROUTES}
      onboardingRedirect="/setup"
    >
      {children}
    </AppShellRoute>
  );
}
