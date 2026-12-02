'use client';

import { useState } from 'react';
import { Button, Avatar } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { tasks, taskStats, type TaskStatus } from './tasks-data';

const statusColors: Record<TaskStatus, string> = {
  'New': 'bg-info-subtle text-info-strong',
  'In progress': 'bg-warning-subtle text-warning-strong',
  'Waiting': 'bg-info-subtle text-info-strong',
  'In review': 'bg-ai-subtle text-ai-text',
  'Done': 'bg-success-subtle text-success-strong',
};

const priorityColors: Record<string, string> = {
  'Low': 'text-ink-500',
  'Normal': 'text-ink-700',
  'High': 'text-danger-text',
};

export function TasksView() {
  const [tab, setTab] = useState<'responsible' | 'assisting' | 'created' | 'following' | 'all'>(
    'responsible',
  );
  const [view, setView] = useState<'list' | 'board' | 'gantt' | 'calendar'>('list');
  const [newTask, setNewTask] = useState('');

  const filteredTasks = tasks.filter((t) => {
    if (tab === 'responsible') return t.role === 'Responsible';
    if (tab === 'assisting') return t.role === 'Assisting';
    if (tab === 'created') return t.role === 'Responsible'; // placeholder
    if (tab === 'following') return t.role === 'Following';
    return true;
  });

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">My tasks</h1>
          <p className="text-base text-ink-500">
            {taskStats.open} open · {taskStats.overdue} overdue · {taskStats.hoursLogged} logged this week
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm">Team view</Button>
          <Button size="sm">Focus mode</Button>
          <Button variant="primary">New task</Button>
        </div>
      </div>

      {/* Alert badges */}
      <div className="flex gap-2 flex-wrap">
        <span className="inline-flex items-center gap-2 rounded-full bg-danger-faint px-3 py-1">
          <span className="text-sm font-semibold text-danger-strong">{taskStats.alerts.overdue}</span>
          <span className="text-sm text-danger-text">Overdue</span>
        </span>
        <span className="inline-flex items-center gap-2 rounded-full bg-warning-faint px-3 py-1">
          <span className="text-sm font-semibold text-warning-strong">{taskStats.alerts.dueToday}</span>
          <span className="text-sm text-warning-text">Due today</span>
        </span>
        <span className="inline-flex items-center gap-2 rounded-full bg-info-faint px-3 py-1">
          <span className="text-sm font-semibold text-info-strong">{taskStats.alerts.newComments}</span>
          <span className="text-sm text-info-text">New comments</span>
        </span>
        <span className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1">
          <span className="text-sm font-semibold text-ink">{taskStats.alerts.waitingReview}</span>
          <span className="text-sm text-ink-500">Waiting for my review</span>
        </span>
      </div>

      {/* Tabs */}
      <div className="flex gap-6 border-b border-line">
        {(['responsible', 'assisting', 'created', 'following', 'all'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'border-b-2 py-2 text-base font-medium capitalize',
              tab === t ? 'border-primary text-ink' : 'border-transparent text-ink-500',
            )}
          >
            {t === 'responsible' ? "I'm responsible" : t === 'assisting' ? "I'm assisting" : t === 'created' ? 'I created' : t === 'following' ? "I'm following" : 'All team tasks'}
          </button>
        ))}
      </div>

      {/* View toggles */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-line text-sm">
          {(['list', 'board', 'gantt', 'calendar'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              disabled={v !== 'list'}
              className={cn(
                'h-9 px-3 font-medium capitalize',
                view === v ? 'bg-ink text-white' : 'bg-surface text-ink cursor-not-allowed opacity-50',
              )}
              title={v !== 'list' ? `${v} view is not built yet` : undefined}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      {/* Add task input + filters */}
      <div className="space-y-2">
        <input
          type="text"
          value={newTask}
          onChange={(e) => setNewTask(e.target.value)}
          placeholder="Add a task and press Enter"
          className="w-full rounded-md border border-line bg-surface px-4 py-2 text-base placeholder:text-ink-placeholder focus:outline-none focus:ring"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newTask.trim()) {
              setNewTask('');
            }
          }}
        />
        <div className="flex gap-2 flex-wrap text-xs">
          <select className="h-8 rounded-md border border-line bg-surface px-2 focus-visible:outline-none focus-visible:ring">
            <option>Responsible: me</option>
          </select>
          <select className="h-8 rounded-md border border-line bg-surface px-2 focus-visible:outline-none focus-visible:ring">
            <option>Deadline</option>
          </select>
          <select className="h-8 rounded-md border border-line bg-surface px-2 focus-visible:outline-none focus-visible:ring">
            <option>Project</option>
          </select>
        </div>
      </div>

      {/* Task table */}
      {view === 'list' && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th className="w-6 p-3">
                  <input
                    type="checkbox"
                    className="h-4 w-4 cursor-pointer rounded border border-line"
                  />
                </th>
                <th className="p-3 text-left">Task</th>
                <th className="p-3 text-left">Responsible</th>
                <th className="p-3 text-left">Deadline</th>
                <th className="p-3 text-left">Status</th>
                <th className="p-3 text-left">Priority</th>
                <th className="p-3 text-left">Time</th>
                <th className="p-3 text-left">Latest activity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredTasks.map((task) => (
                <tr
                  key={task.id}
                  className={cn(
                    'hover:bg-surface-hover',
                    task.isCompleted && 'bg-surface-muted opacity-60',
                  )}
                >
                  <td className="p-3">
                    <input
                      type="checkbox"
                      checked={task.isCompleted || false}
                      className="h-4 w-4 cursor-pointer rounded border border-line"
                      onChange={() => {}}
                    />
                  </td>
                  <td className="p-3">
                    <p className={cn('font-medium text-ink', task.isCompleted && 'line-through text-ink-500')}>
                      {task.title}
                    </p>
                    <p className="text-xs text-ink-500">{task.category}</p>
                  </td>
                  <td className="p-3 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <Avatar size="sm" initials={task.responsible.initials} tone="info" label={task.responsible.name} />
                      <span className="text-xs font-medium text-ink-500">{task.role}</span>
                    </div>
                  </td>
                  <td className="p-3 whitespace-nowrap text-sm">
                    <span className={cn(
                      task.deadlineType === 'overdue' && 'text-danger-text font-medium',
                      task.deadlineType === 'today' && 'text-warning-text font-medium',
                    )}>
                      {task.deadline}
                    </span>
                  </td>
                  <td className="p-3">
                    <span className={cn(
                      'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                      statusColors[task.status],
                    )}>
                      {task.status}
                    </span>
                  </td>
                  <td className={cn('p-3 text-sm font-medium', priorityColors[task.priority])}>
                    {task.priority}
                  </td>
                  <td className="p-3 whitespace-nowrap text-sm text-ink-500">
                    {task.timeLogged || '—'}
                  </td>
                  <td className="p-3 text-sm text-ink-500">
                    {task.latestActivity}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Placeholder for other views */}
      {(view === 'board' || view === 'gantt' || view === 'calendar') && (
        <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <p className="text-md font-semibold capitalize">{view} view is not built yet</p>
          <p className="mt-2 text-base text-ink-500">Use the List view to manage your tasks.</p>
        </div>
      )}
    </div>
  );
}
