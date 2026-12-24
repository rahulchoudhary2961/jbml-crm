import type { Metadata } from 'next';
import { SharedDocument } from './shared-document';

// The address is the only key to the document, so it stays out of search engines, and out of what other sites are told about where a visitor came from.
export const metadata: Metadata = {
  title: 'Shared document',
  description: 'A document that was shared with you.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function SharedDocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedDocument token={token} />;
}
