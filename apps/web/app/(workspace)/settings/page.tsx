import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Settings · [Your Brand]' };

const sections = [
  { href: '/settings/company', title: 'Company profile', text: 'Name, GSTIN, state and address printed on quotes and invoices.' },
  { href: '/settings/team', title: 'Team', text: 'Invite people, change roles, deactivate leavers and see seats used.' },
  { href: '/settings/roles', title: 'Roles and permissions', text: 'Choose what each role may view, edit, move to another stage, delete, import and export, and which settings it may change.' },
  { href: '/settings/departments', title: 'Departments', text: 'Who works where and who heads it. Overdue tasks are reported to the head.' },
  { href: '/tasks/access', title: 'Task permissions', text: 'Who can see, change, assign and delete tasks, templates and flows: roles for people, departments and projects.' },
  { href: '/settings/tasks', title: 'Task settings', text: 'The usual deadline of a new task, and when an overdue one goes to the department head.' },
  { href: '/settings/history', title: 'Change history', text: 'Who changed what and when, over all your records. Filter by person, kind of record and dates.' },
  { href: '/settings/activity-log', title: 'Activity log', text: 'Sign-ins, settings changes, exports and deletions. For the owner and admins; nobody can edit it.' },
  { href: '/settings/assignment', title: 'Lead assignment', text: 'Rules that give every new lead an owner: by source or taking turns.' },
  { href: '/settings/custom-fields', title: 'Custom fields', text: 'Add your own fields to leads, deals, contacts, companies, quotes, invoices and tasks. Make them required or private.' },
  { href: '/settings/form-layouts', title: 'Form layouts', text: 'Arrange the fields of each form into sections, hide what you do not need, and set the order. Per pipeline for deals.' },
  { href: '/settings/lists', title: 'Dropdown lists', text: 'Lead sources, contact and company types, industries, deal types and salutations. Rename a value and every record follows.' },
  { href: '/settings/detail-templates', title: 'Detail templates', text: 'Which legal details each kind of client has: an individual’s PAN, a proprietor’s trade name, a company’s CIN.' },
  { href: '/settings/forms', title: 'Web forms', text: 'Forms for your website that make leads, deals or quotes. Choose the fields, consent, duplicates, owners and look.' },
  { href: '/settings/crm', title: 'CRM settings', text: 'Repeat sales: what happens when a client you already know sends a new enquiry.' },
  { href: '/settings/exceptions', title: 'Exceptions', text: 'Phone numbers and emails that never create a lead or deal on their own from an incoming email or call.' },
  { href: '/settings/email-templates', title: 'Email templates', text: 'Write an email once with merge fields like the client name and deal amount, and use it when you log an email.' },
  { href: '/settings/documents', title: 'Document templates', text: 'Templates for quotes, invoices and proposals as PDF or Word files: which company details, bank accounts, stamp and UPI QR code they print.' },
  { href: '/settings/lead-stages', title: 'Lead stages', text: 'Name the steps a lead goes through, mark lost stages, and choose what a lead needs before each step.' },
  { href: '/settings/record-types', title: 'Record types', text: 'Your own kinds of record, like contracts or service requests: stages, fields, links to deals and contacts, products and who can use them.' },
  { href: '/settings/document-stages', title: 'Quote and invoice stages', text: 'Name the steps of quotes and invoices, colour them and order them. They are the columns of the board.' },
  { href: '/settings/channels', title: 'Channels', text: 'WhatsApp, email, SMS, phone calls, Instagram, Facebook and your website chat: switch them on and get the chat code.' },
  { href: '/settings/currencies', title: 'Currencies', text: 'Currencies your deals and leads can be in, with rates to the rupee by date. Reports add up in ₹.' },
  { href: '/settings/units', title: 'Units of measurement', text: 'The units your catalogue and product lines use, like piece, kg, metre or hour.' },
  { href: '/settings/billing', title: 'Billing and plan', text: 'Your plan, its limits, and adding seats.' },
];

export default function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <h1 className="text-3xl font-semibold">Settings</h1>
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {sections.map((s) => (
          <li key={s.href}>
            <Link href={s.href} className="block rounded-lg border border-line bg-surface p-4 hover:bg-surface-subtle">
              <p className="text-md font-semibold">{s.title}</p>
              <p className="mt-1 text-base text-ink-500">{s.text}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
