import {
  BarChart3, BookOpen, Calendar, CheckSquare, CircleCheck, Clock, Columns3, Contact, FileText, Folder,
  GanttChart, Globe, Headphones, Home, LayoutGrid, Megaphone, MessageCircle, Network, Package, Repeat,
  SlidersHorizontal, Sparkles, Target, Users, Video, Zap, KanbanSquare,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Sample count badge from the design. */
  badge?: number;
  /** False until the page exists; the item shows but is not a link. */
  built?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Sidebar structure from the Figma screens (PRD "Product surfaces and navigation"). */
export const navGroups: NavGroup[] = [
  {
    title: 'Workspace',
    items: [
      { label: 'Feed', href: '/feed', icon: Home },
      { label: 'Messenger', href: '/messenger', icon: MessageCircle, badge: 12, built: true },
      { label: 'Meetings', href: '/meetings', icon: Video },
      { label: 'Calendar', href: '/calendar', icon: Calendar, badge: 4 },
      { label: 'Drive', href: '/drive', icon: Folder },
      { label: 'Workgroups', href: '/workgroups', icon: Users },
      { label: 'Knowledge base', href: '/knowledge', icon: BookOpen },
    ],
  },
  {
    title: 'CRM',
    items: [
      { label: 'Leads', href: '/leads', icon: Target, badge: 46, built: true },
      { label: 'Deals', href: '/deals', icon: KanbanSquare, built: true },
      { label: 'Contacts', href: '/contacts', icon: Contact, built: true },
      { label: 'Contact center', href: '/contact-center', icon: Headphones, badge: 24 },
      { label: 'Quotes & invoices', href: '/invoices', icon: FileText, built: true },
      { label: 'Catalog & store', href: '/catalog', icon: Package },
      { label: 'Marketing', href: '/marketing', icon: Megaphone },
      { label: 'Analytics', href: '/analytics', icon: BarChart3, built: true },
    ],
  },
  {
    title: 'Tasks & projects',
    items: [
      { label: 'My tasks', href: '/tasks', icon: CheckSquare, built: true },
      { label: 'Kanban board', href: '/board', icon: Columns3, built: true },
      { label: 'Gantt', href: '/gantt', icon: GanttChart },
      { label: 'Scrum', href: '/scrum', icon: Repeat },
    ],
  },
  {
    title: 'Company',
    items: [
      { label: 'People', href: '/people', icon: Network },
      { label: 'Time & absence', href: '/time', icon: Clock },
      { label: 'Approvals & e-sign', href: '/approvals', icon: CircleCheck, badge: 4 },
      { label: 'Automation', href: '/automation', icon: Zap },
    ],
  },
  {
    title: 'Build',
    items: [
      { label: 'Sites', href: '/sites', icon: Globe },
      { label: 'AI assistant', href: '/ai', icon: Sparkles },
      { label: 'Apps & API', href: '/apps', icon: LayoutGrid },
      { label: 'Settings', href: '/settings', icon: SlidersHorizontal, built: true },
    ],
  },
];
