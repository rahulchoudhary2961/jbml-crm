import { redirect } from 'next/navigation';

// Leads is the first built screen; it becomes the Feed/dashboard later.
export default function Home() {
  redirect('/leads');
}
