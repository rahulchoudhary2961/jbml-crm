import {
  BarChart3, BookOpen, ChartNoAxesColumn, FolderKanban, Workflow, Calendar, CheckSquare, CircleCheck, Clock, Columns3, Contact, FileText, Folder,
  GanttChart, GitBranch, Globe, Headphones, Home, LayoutGrid, Megaphone, MessageCircle, MessagesSquare, Network, Package, Repeat,
  SlidersHorizontal, Sparkles, Target, Trash2, Users, Video, Zap, KanbanSquare,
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

/** The pages open to a guest (COL-10); everything else belongs to the company. */
const GUEST_PAGES = ['/messenger', '/tasks', '/tasks/chats', '/projects', '/board', '/gantt', '/scrum'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const guestMay = (path: string) => {
  const [, page, id, ...rest] = path.split('/');
  return GUEST_PAGES.includes(path) || ((page === 'projects' || page === 'tasks') && UUID.test(id ?? '') && !rest.length);
};

/** Sidebar structure from the Figma screens (PRD "Product surfaces and navigation"). */
export const navGroups: NavGroup[] = [
  {
    title: 'Workspace',
    items: [
      { label: 'Feed', href: '/feed', icon: Home },
      { label: 'Messenger', href: '/messenger', icon: MessageCircle, built: true },
      { label: 'Meetings', href: '/meetings', icon: Video },
      { label: 'Calendar', href: '/calendar', icon: Calendar },
      { label: 'Drive', href: '/drive', icon: Folder },
      { label: 'Workgroups', href: '/workgroups', icon: Users },
      { label: 'Knowledge base', href: '/knowledge', icon: BookOpen },
    ],
  },
  {
    title: 'CRM',
    items: [
      { label: 'Leads', href: '/leads', icon: Target, built: true },
      { label: 'Deals', href: '/deals', icon: KanbanSquare, built: true },
      { label: 'Contacts', href: '/contacts', icon: Contact, built: true },
      { label: 'Contact center', href: '/contact-center', icon: Headphones, built: true },
      { label: 'Quotes & invoices', href: '/invoices', icon: FileText, built: true },
      { label: 'Catalog', href: '/catalog', icon: Package, built: true },
      { label: 'Marketing', href: '/marketing', icon: Megaphone },
      { label: 'Analytics', href: '/analytics', icon: BarChart3, built: true },
      { label: 'Recycle bin', href: '/recycle-bin', icon: Trash2, built: true },
    ],
  },
  {
    title: 'Tasks & projects',
    items: [
      { label: 'My tasks', href: '/tasks', icon: CheckSquare, built: true },
      { label: 'Task chats', href: '/tasks/chats', icon: MessagesSquare, built: true },
      { label: 'Projects', href: '/projects', icon: FolderKanban, built: true },
      { label: 'Kanban board', href: '/board', icon: Columns3, built: true },
      { label: 'Gantt', href: '/gantt', icon: GanttChart, built: true },
      { label: 'Scrum', href: '/scrum', icon: Repeat, built: true },
      { label: 'Flows', href: '/tasks/flows', icon: Workflow, built: true },
      { label: 'Task automation', href: '/tasks/automation', icon: Zap, built: true },
      { label: 'Task reports', href: '/tasks/reports', icon: ChartNoAxesColumn, built: true },
    ],
  },
  {
    title: 'Company',
    items: [
      { label: 'People', href: '/people', icon: Network },
      { label: 'Time & absence', href: '/time', icon: Clock },
      { label: 'Approvals & e-sign', href: '/approvals', icon: CircleCheck },
      { label: 'Automation', href: '/automation', icon: Zap, built: true },
      { label: 'Workflows', href: '/workflows', icon: GitBranch, built: true },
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
