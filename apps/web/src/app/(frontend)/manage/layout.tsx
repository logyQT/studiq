import { AppShellRoute } from '@/components/layout/AppShellRoute';

/** The area is organization-only, so it is always the shared space: no read here. */
export default function ManageLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShellRoute area="/manage" space="shared" onboardingRedirect="/setup/org">
      {children}
    </AppShellRoute>
  );
}
