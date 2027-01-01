'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { TaskChats } from '@/components/tasks/TaskChats';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { refreshLive } from '@/lib/live';

/** Tasks > Task chats (TSK-05). */
export function ChatsView() {
  const router = useRouter();
  const active = useSearchParams().get('task');
  const [fresh, setFresh] = useState(0);
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">Task chats</h1>
        <Button onClick={async () => { await api('/tasks/read-all', { method: 'POST' }).catch(() => undefined); void refreshLive(); setFresh(fresh + 1); }}>Mark all as read</Button>
      </div>
      <TaskChats key={fresh} active={active} onOpen={(id) => router.replace(id ? `/tasks/chats?task=${id}` : '/tasks/chats')} />
    </div>
  );
}
