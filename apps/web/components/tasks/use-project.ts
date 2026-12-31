'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Project } from '@/lib/tasks';

/**
 * One screen of a project (board, Scrum): the project in ?project=, or the first one the person has. `load` gets what the screen shows;
 * `act` runs a change, says why it was refused, and shows the screen as the server has it after that.
 */
export function useProjectScreen<T>(path: string, url: (id: string) => string) {
  const router = useRouter();
  const id = useSearchParams().get('project');
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const urlOf = useRef(url);
  const asked = useRef(0);

  const loadProjects = useCallback(async () => {
    try {
      const mine = (await api<{ projects: Project[] }>('/projects?mine=1')).projects;
      const all = mine.length && id ? mine : (await api<{ projects: Project[] }>('/projects')).projects;
      setProjects(all);
      setError(null);
      const first = mine[0] ?? all[0];
      if (!id && first) router.replace(`${path}?project=${first.id}`);
    } catch (err) {
      setError(err);
    }
  }, [id, path, router]);
  const load = useCallback(async () => {
    if (!id) return;
    const mine = ++asked.current;
    try {
      const d = await api<T>(urlOf.current(id));
      if (mine !== asked.current) return;
      setData(d);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadProjects();
  }, [loadProjects]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    let ok = true;
    try {
      await fn();
      setNotice('');
    } catch (err) {
      ok = false;
      setNotice(err instanceof Error ? err.message : 'Something went wrong');
    }
    await load();
    return ok;
  };
  return { id, projects, data, setData, error, notice, now, act, retry: () => void (id ? load() : loadProjects()), load };
}
