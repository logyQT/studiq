import { AppShellRoute } from '@/components/layout/AppShellRoute';
import { readSpace } from '@/lib/space';

const FULL_WIDTH_ROUTES = ['/app/ai'];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const space = await readSpace();

  return (
    <AppShellRoute area="/app" space={space} fullWidthRoutes={FULL_WIDTH_ROUTES}>
      {children}
    </AppShellRoute>
  );
}
