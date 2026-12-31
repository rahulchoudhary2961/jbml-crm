import type { Metadata } from 'next';
import { FlowsView } from './flows-view';

export const metadata: Metadata = { title: 'Flows · [Your Brand]' };

export default function Page() {
  return <FlowsView />;
}
