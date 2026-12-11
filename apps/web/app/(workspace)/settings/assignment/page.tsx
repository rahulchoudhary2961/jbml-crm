import type { Metadata } from 'next';
import { RulesView } from './rules-view';

export const metadata: Metadata = { title: 'Lead assignment · [Your Brand]' };

export default function AssignmentPage() {
  return <RulesView />;
}
