import type { Metadata } from 'next';
import { CompanyView } from './company-view';

export const metadata: Metadata = { title: 'Company profile · [Your Brand]' };

export default function CompanyPage() {
  return <CompanyView />;
}
