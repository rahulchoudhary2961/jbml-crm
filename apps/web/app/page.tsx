import { redirect } from 'next/navigation';

// For now, redirect to sign-up. Later, check auth and redirect to dashboard.
export default function Home() {
  redirect('/signup');
}
