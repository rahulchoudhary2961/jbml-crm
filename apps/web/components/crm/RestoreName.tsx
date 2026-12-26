'use client';

import { Button } from '@/components/ui';

/** The names lead stages and quote and invoice stages come with, by their code, which a rename does not change (CRM-24, CRM-39). */
export const LEAD_STAGE_NAMES: Record<string, string> = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', unqualified: 'Not a fit', converted: 'Converted' };
export const DOCUMENT_STAGE_NAMES: Record<'quote' | 'invoice', Record<string, string>> = {
  quote: { draft: 'Draft', sent: 'Sent', viewed: 'Viewed', accepted: 'Accepted', rejected: 'Rejected' },
  invoice: { draft: 'Draft', sent: 'Sent', viewed: 'Viewed', paid: 'Paid', overdue: 'Overdue', cancelled: 'Cancelled' },
};

/** Puts a renamed default value or stage back to the name it came with. It fills the name in; saving is still the person's to do. */
export function RestoreName({ name, original, onRestore }: { name: string; original: string | null | undefined; onRestore: (name: string) => void }) {
  if (!original || name.trim() === original) return null;
  return (
    <Button size="sm" title={`It came as “${original}”`} aria-label={`Restore the original name “${original}” of ${name || 'this value'}`} onClick={() => onRestore(original)}>
      Restore original name
    </Button>
  );
}
