import type { Metadata } from 'next';
import { ProjectsView } from './projects-view';

export const metadata: Metadata = { title: 'Projects · [Your Brand]' };

export default function ProjectsPage() {
  return <ProjectsView />;
}
