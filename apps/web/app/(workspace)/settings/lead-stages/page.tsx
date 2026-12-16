import type { Metadata } from 'next';
import { StagesView } from './stages-view';

export const metadata: Metadata = { title: 'Lead stages · [Your Brand]' };

export default function LeadStagesPage() {
  return <StagesView />;
}
