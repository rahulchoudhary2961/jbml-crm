'use client';

import type { ReactNode } from 'react';

/** A person's name in a list that filters the list to them when clicked (Bitrix24's clickable user, crm-modules.md §2.0). */
export function PersonFilter({ name, onFilter, children }: { name: string; onFilter: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={`Show only ${name}`}
      className="inline-flex items-center gap-2 text-left hover:underline"
      onClick={(e) => {
        e.stopPropagation();
        onFilter();
      }}
    >
      {children}
    </button>
  );
}
