import type { Metadata } from 'next';
import { PublicChat } from './public-chat';

export const metadata: Metadata = { title: 'Chat' };

export default async function PublicChatPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <PublicChat chatKey={key} />;
}
