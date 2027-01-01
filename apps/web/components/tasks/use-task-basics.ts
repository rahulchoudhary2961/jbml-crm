'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, type Person, type Project } from '@/lib/tasks';

/** The people and projects every task form needs. A list that does not load stays empty: the form's own save still explains what is wrong. */
export function useTaskBasics() {
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const loadProjects = useCallback(() => {
    api<{ projects: Project[] }>('/projects')
      .then((d) => setProjects(d.projects))
      .catch(() => {});
  }, []);
  useEffect(() => {
    api<{ people: Person[]; me: string }>('/people?guests=1')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
    loadProjects();
  }, [loadProjects]);
  return { people, me, projects, loadProjects };
}
