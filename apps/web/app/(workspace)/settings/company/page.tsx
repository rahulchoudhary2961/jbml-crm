import type { Metadata } from 'next';
import { CompanyView } from './company-view';
import { CompanyDocuments } from './company-documents';
import { OwnCompanies } from './own-companies';

export const metadata: Metadata = { title: 'Company profile · [Your Brand]' };

export default function CompanyPage() {
  return (
    <>
      <CompanyView />
      <CompanyDocuments />
      <OwnCompanies />
    </>
  );
}
