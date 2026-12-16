import type { Metadata } from 'next';
import { BinView } from './bin-view';

export const metadata: Metadata = { title: 'Recycle bin · [Your Brand]' };

export default function RecycleBinPage() {
  return <BinView />;
}
