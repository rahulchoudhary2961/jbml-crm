// Sample tasks data. Replace with real API when backend exists.

export type TaskStatus = 'New' | 'In progress' | 'Waiting' | 'In review' | 'Done';
export type TaskPriority = 'Low' | 'Normal' | 'High';
export type TaskCategory = 'Deal' | 'Finance' | 'Website revamp' | 'Trade Fair 2027' | 'Hiring' | 'Sales' | 'Onboarding';

export interface Task {
  id: string;
  title: string;
  category: TaskCategory;
  responsible: { initials: string; name: string };
  role: 'Responsible' | 'Assisting' | 'Reviewer' | 'Following'; // shown as badge
  deadline: string; // e.g. "Overdue · Yesterday", "Today, 6 PM", "Tomorrow", "Fri, 4 Dec"
  deadlineType?: 'overdue' | 'today' | 'upcoming'; // for styling
  status: TaskStatus;
  priority: TaskPriority;
  timeLogged?: string; // e.g. "0:45", "4 reports", "1:10"
  latestActivity: string; // e.g. "Arjun: freight line updated"
  isCompleted?: boolean;
}

export interface TaskStats {
  open: number;
  overdue: number;
  hoursLogged: string; // "6h 40m"
  alerts: {
    overdue: number;
    dueToday: number;
    newComments: number;
    waitingReview: number;
  };
}

export const taskStats: TaskStats = {
  open: 8,
  overdue: 3,
  hoursLogged: '6h 40m',
  alerts: {
    overdue: 3,
    dueToday: 5,
    newComments: 7,
    waitingReview: 2,
  },
};

const PS = { initials: 'PS', name: 'Priya Sharma' };
const AM = { initials: 'AM', name: 'Arjun Mehta' };
const RV = { initials: 'RV', name: 'Rohit Verma' };
const NK = { initials: 'NK', name: 'Neha Kapoor' };
const AR = { initials: 'AR', name: 'Ananya Roy' };

export const tasks: Task[] = [
  {
    id: 't1',
    title: 'Send revised quote to Jaipur Handlooms',
    category: 'Deal',
    responsible: PS,
    role: 'Responsible',
    deadline: 'Overdue · Yesterday',
    deadlineType: 'overdue',
    status: 'In progress',
    priority: 'High',
    timeLogged: '0:45',
    latestActivity: 'Arjun: freight line updated',
  },
  {
    id: 't2',
    title: 'Approve November expense reports',
    category: 'Finance',
    responsible: PS,
    role: 'Responsible',
    deadline: 'Today, 6 PM',
    deadlineType: 'today',
    status: 'Waiting',
    priority: 'Normal',
    latestActivity: '4 reports waiting',
  },
  {
    id: 't3',
    title: 'Review website hero copy',
    category: 'Website revamp',
    responsible: PS,
    role: 'Reviewer',
    deadline: 'Tomorrow',
    deadlineType: 'upcoming',
    status: 'In review',
    priority: 'Normal',
    timeLogged: '0:20',
    latestActivity: 'Farhan attached v3',
  },
  {
    id: 't4',
    title: 'Confirm stall size with organisers',
    category: 'Trade Fair 2027',
    responsible: RV,
    role: 'Assisting',
    deadline: 'Overdue · 30 Nov',
    deadlineType: 'overdue',
    status: 'In progress',
    priority: 'High',
    timeLogged: '1:10',
    latestActivity: 'Rohit: waiting for their reply',
  },
  {
    id: 't5',
    title: 'Prepare supply agreement for e-signature',
    category: 'Deal',
    responsible: PS,
    role: 'Responsible',
    deadline: 'Fri, 4 Dec',
    deadlineType: 'upcoming',
    status: 'New',
    priority: 'High',
    latestActivity: 'Created from meeting notes',
  },
  {
    id: 't6',
    title: 'Interview: design intern',
    category: 'Hiring',
    responsible: PS,
    role: 'Responsible',
    deadline: 'Tue, 1 Dec',
    deadlineType: 'upcoming',
    status: 'Done',
    priority: 'Normal',
    timeLogged: '1:00',
    latestActivity: 'Completed Tuesday',
    isCompleted: true,
  },
  {
    id: 't7',
    title: 'Update dealer price list for Q1',
    category: 'Sales',
    responsible: NK,
    role: 'Following',
    deadline: '15 Dec',
    deadlineType: 'upcoming',
    status: 'In progress',
    priority: 'Normal',
    timeLogged: '2:30',
    latestActivity: 'Neha: 60% done',
  },
  {
    id: 't8',
    title: 'Train Kavya on the new CRM',
    category: 'Onboarding',
    responsible: PS,
    role: 'Responsible',
    deadline: '18 Dec',
    deadlineType: 'upcoming',
    status: 'New',
    priority: 'Low',
    latestActivity: 'Checklist 0 of 6',
  },
  {
    id: 't9',
    title: 'Plan Q1 sales targets',
    category: 'Sales',
    responsible: PS,
    role: 'Responsible',
    deadline: '20 Dec',
    deadlineType: 'upcoming',
    status: 'New',
    priority: 'Normal',
    latestActivity: 'No activity yet',
  },
  {
    id: 't10',
    title: 'File monthly GST return',
    category: 'Finance',
    responsible: AR,
    role: 'Following',
    deadline: '20 Dec',
    deadlineType: 'upcoming',
    status: 'Waiting',
    priority: 'High',
    latestActivity: 'Ananya: data from invoices ready',
  },
];
