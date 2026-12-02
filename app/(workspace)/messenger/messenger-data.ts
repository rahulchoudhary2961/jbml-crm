// Sample messenger data. Replace with real API when backend exists.

export type MessageType = 'text' | 'file' | 'system' | 'typing';
export type FileType = 'xlsx' | 'doc' | 'pdf' | 'image';

export interface User {
  id: string;
  name: string;
  initials: string;
  avatar?: string;
  online?: boolean;
}

export interface Message {
  id: string;
  user: User;
  type: MessageType;
  content: string; // text or file name
  timestamp: string; // "10:02", "10:11", etc.
  file?: {
    name: string;
    size: string; // "248 KB"
    type: FileType;
    action?: { text: string; link: string }; // "Open" link
  };
  reactions?: Array<{ emoji: string; count: number }>;
  mentions?: string[]; // @name mentions
  taskCreated?: { text: string; link: string }; // "Rohit Verma created a task..."
}

export interface Chat {
  id: string;
  name: string;
  avatar?: string;
  members: number;
  online?: number;
  lastMessage: string;
  timestamp: string;
  unread?: number;
  isExternal?: boolean;
  isPinned?: boolean;
  isGroup: boolean;
}

export interface GroupInfo {
  name: string;
  avatar: string;
  description: string;
  memberCount: number;
  members: User[];
  pinnedMessages: Array<{ text: string }>;
  sharedFiles: Array<{ name: string; type: FileType }>;
  retention: string;
}

const RV = { id: 'rv', name: 'Rohit Verma', initials: 'RV', online: true };
const NK = { id: 'nk', name: 'Neha Kapoor', initials: 'NK', online: true };
const AM = { id: 'am', name: 'Arjun Mehta', initials: 'AM', online: false };
const PS = { id: 'ps', name: 'Priya Sharma', initials: 'PS', online: true };
const AR = { id: 'ar', name: 'Ananya Roy', initials: 'AR', online: true };
const KN = { id: 'kn', name: 'Kavya Nair', initials: 'KN', online: false };

export const chats: Chat[] = [
  {
    id: 'chat1',
    name: 'Sales team',
    avatar: 'ST',
    members: 12,
    online: 4,
    lastMessage: 'Priya: Approved. Let\'s lock it at 5%',
    timestamp: '10:45',
    isGroup: true,
  },
  {
    id: 'chat2',
    name: 'announcements',
    members: 15,
    online: 8,
    lastMessage: 'Ananya: The 2027 holiday list is live',
    timestamp: '9:30',
    unread: 2,
    isGroup: true,
  },
  {
    id: 'chat3',
    name: 'Ananya Rao',
    members: 1,
    lastMessage: 'Can you share the offer letter draft?',
    timestamp: '9:12',
    unread: 1,
    isGroup: false,
  },
  {
    id: 'chat4',
    name: 'Jaipur Handlooms',
    avatar: 'JH',
    members: 1,
    lastMessage: 'Meera: Thanks, we will review today',
    timestamp: 'Yesterday',
    isExternal: true,
    isGroup: false,
  },
  {
    id: 'chat5',
    name: 'Design squad',
    members: 8,
    online: 3,
    lastMessage: 'Farhan: New product photos are up',
    timestamp: 'Yesterday',
    unread: 5,
    isGroup: true,
  },
  {
    id: 'chat6',
    name: 'Rohit Verma',
    members: 1,
    lastMessage: 'You: See you at 3',
    timestamp: 'Tue',
    isGroup: false,
  },
  {
    id: 'chat7',
    name: 'Kavya Nair',
    members: 1,
    lastMessage: 'Voice message · 0:42',
    timestamp: 'Tue',
    isGroup: false,
  },
  {
    id: 'chat8',
    name: 'Help desk bot',
    avatar: 'HB',
    members: 1,
    lastMessage: 'Your laptop request was approved',
    timestamp: 'Mon',
    isGroup: false,
  },
];

export const salesTeamMessages: Message[] = [
  {
    id: 'm1',
    user: RV,
    type: 'text',
    content:
      'Morning team. Jaipur Handlooms wants the revised quote before their 4 PM call.',
    timestamp: '10:02',
  },
  {
    id: 'm2',
    user: NK,
    type: 'text',
    content: 'Here is the updated price list with the new cotton rates.',
    timestamp: '10:11',
  },
  {
    id: 'm3',
    user: NK,
    type: 'file',
    content: 'Q4 price list.xlsx',
    timestamp: '10:11',
    file: {
      name: 'Q4 price list.xlsx',
      size: '248 KB',
      type: 'xlsx',
      action: { text: 'Open', link: '#' },
    },
  },
  {
    id: 'm4',
    user: AM,
    type: 'text',
    content:
      "I'll update the freight line and send it. @Priya can you approve a 5% discount for a 12-month order?",
    timestamp: '10:24',
    mentions: ['@Priya'],
  },
  {
    id: 'm5',
    user: PS,
    type: 'text',
    content: "Approved. Let's lock it at 5% for the 12-month order.",
    timestamp: '10:45',
  },
  {
    id: 'm6',
    user: { id: 'sys', name: 'System', initials: 'SYS' },
    type: 'system',
    content:
      'Rohit Verma created a task from a message: Send revised quote to Jaipur Handlooms',
    timestamp: '10:45',
    taskCreated: {
      text: 'Send revised quote to Jaipur Handlooms',
      link: '#',
    },
  },
];

export const salesTeamInfo: GroupInfo = {
  name: 'Sales team',
  avatar: 'ST',
  description: 'Group chat · created by Rohit Verma',
  memberCount: 12,
  members: [
    { id: 'ps', name: 'Priya Sharma', initials: 'PS', online: true },
    { id: 'rv', name: 'Rohit Verma', initials: 'RV', online: true },
    { id: 'nk', name: 'Neha Kapoor', initials: 'NK', online: true },
    { id: 'am', name: 'Arjun Mehta', initials: 'AM', online: false },
    { id: 'kn', name: 'Kavya Nair', initials: 'KN', online: false },
    { id: 'sg', name: 'Suresh Ghai', initials: 'SG', online: false },
  ],
  pinnedMessages: [
    {
      text: "Discounts above 5% need Priya's approval before 5 PM.",
    },
  ],
  sharedFiles: [
    { name: 'Q4 price list.xlsx', type: 'xlsx' },
    { name: 'Proposal — Jaipur Handlooms.docx', type: 'doc' },
    { name: 'Trade fair stall plan.pdf', type: 'pdf' },
  ],
  retention: 'forever',
};
