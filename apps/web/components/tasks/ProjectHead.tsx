'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { PersonAvatar } from '@/app/(workspace)/tasks/task-ui';
import { fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { GuestMark, ProjectPicture } from './ProjectPicture';
import { formatDay, personById, type Person, type Project, type ProjectDetail } from '@/lib/tasks';

export type ProjectTab = 'chat' | 'overview' | 'list' | 'board' | 'gantt' | 'scrum' | 'calendar' | 'feed' | 'files';
const TABS: [ProjectTab, string][] = [['chat', 'Chats'], ['overview', 'Overview'], ['list', 'List'], ['board', 'Kanban'], ['gantt', 'Gantt'], ['scrum', 'Scrum'], ['calendar', 'Calendar'], ['feed', 'Feed'], ['files', 'Files']];
const NEEDS: Partial<Record<ProjectTab, 'post_view' | 'calendar_view' | 'files_view'>> = { feed: 'post_view', calendar: 'calendar_view', files: 'files_view' };
export const linkButton = 'inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle';

/** Without a tab the project opens with the tool chosen for it, the main chat unless someone chose another. */
export function projectHref(id: string, tab?: ProjectTab) {
  if (!tab) return `/projects/${id}`;
  return tab === 'board' || tab === 'gantt' || tab === 'scrum' ? `/${tab}?project=${id}` : `/projects/${id}?tab=${tab}`;
}
/** Tasks can be added: the person may, and the project is not put away. */
export const mayCreate = (p: ProjectDetail) => p.can.create && !p.archived_at;

/** The same head on every screen of a project: its name, the way to another project, its people and the tabs (TSK-18). */
export function ProjectHead({ project, tab, people, projects, title, note, children }: { project: ProjectDetail; tab: ProjectTab; people: Person[]; projects: Project[]; title?: string; note?: string; children?: ReactNode }) {
  const router = useRouter();
  const members = project.members.map((m) => personById(people, m.user_id)).filter(Boolean) as Person[];
  const others = projects.some((p) => p.id === project.id) ? projects : [project, ...projects];
  const count = project.members.length;
  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm text-ink-500"><Link href="/projects" className="text-primary hover:underline">Projects</Link> / {project.name}</nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <ProjectPicture id={project.id} name={project.name} avatarId={project.avatar_id} guests={project.has_guests} size="md" />
            <h1 className="min-w-0 break-words text-3xl font-semibold">{title ?? project.name}</h1>
            {others.length > 1 && (
              <select aria-label="Switch project" className={cn(fieldBase, 'h-8 max-w-56 text-sm')} value={project.id} onChange={(e) => router.push(projectHref(e.target.value, tab))}>
                {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {project.has_guests && <GuestMark />}
            {project.is_private && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink-700">Private</span>}
            {project.archived_at && <span className="rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-semibold text-warning-strong">Archived</span>}
          </div>
          <p className="text-base text-ink-500">{note ?? `${project.open_count} open of ${project.task_count} task${project.task_count === 1 ? '' : 's'}${project.due_date ? ` · due ${formatDay(project.due_date)}` : ''} · ${count} member${count === 1 ? '' : 's'}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {members.length > 0 && (
            <Link href={projectHref(project.id, 'overview')} className="flex -space-x-1" aria-label={`${count} members`}>
              {members.slice(0, 6).map((m) => <PersonAvatar key={m.id} person={m} size="md" />)}
              {members.length > 6 && <span className="pl-2 text-sm text-ink-500">+{members.length - 6}</span>}
            </Link>
          )}
          {children}
        </div>
      </div>
      <nav aria-label="Project screens" className="flex gap-6 overflow-x-auto border-b border-line text-md">
        {TABS.filter(([id]) => (id === 'chat' ? project.in_chat : !NEEDS[id] || project.can[NEEDS[id]] || id === tab)).map(([id, label]) => (
          <Link key={id} href={projectHref(project.id, id)} aria-current={tab === id ? 'page' : undefined} className={cn('whitespace-nowrap border-b-2 py-2', tab === id ? 'border-ink font-medium' : 'border-transparent text-ink-500 hover:text-ink')}>{label}</Link>
        ))}
      </nav>
      {project.archived_at && <p className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">This project is archived. Its tasks can be read; restore the project to work on it.</p>}
      {!project.can.view && <p className="rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">The owner lets only some people see every task here. You see the tasks you take part in.</p>}
    </>
  );
}
