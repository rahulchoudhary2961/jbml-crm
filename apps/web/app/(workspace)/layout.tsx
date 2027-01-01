import { WarmLists } from '@/components/crm/WarmLists';
import { GuestGate } from '@/components/layout/GuestGate';
import { Sidebar } from '@/components/layout/Sidebar';
import { Topbar } from '@/components/layout/Topbar';
import { ConfirmHost } from '@/components/ui';

/** Shared shell for every workspace page: sidebar, top bar and the page content. */
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only rounded-md border border-line bg-surface px-3 py-2 text-base font-medium focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50">
        Skip to the page
      </a>
      <WarmLists />
      <ConfirmHost />
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-6 focus:outline-none">
          <GuestGate>{children}</GuestGate>
        </main>
      </div>
    </div>
  );
}
