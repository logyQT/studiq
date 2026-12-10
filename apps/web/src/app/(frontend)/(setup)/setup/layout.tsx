import { SetupChrome } from '@/app/(frontend)/(setup)/setup/setup-chrome';

export default function SetupLayout({ children }: { children: React.ReactNode }) {
  return <SetupChrome>{children}</SetupChrome>;
}
