/** Shown while the chat loads (also the Suspense boundary for the route's params). */
export default function Loading() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <p role="status" className="text-ink-500">
        Loading…
      </p>
    </div>
  );
}
