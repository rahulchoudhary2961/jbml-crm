// API client for the web app: adds the session headers and surfaces the server's message.

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Calls the API with the session headers. Errors carry the server's message and status. */
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = localStorage.getItem('token');
  const tenantId = localStorage.getItem('tenantId');
  if (!token || !tenantId) {
    window.location.replace('/signin');
    throw new ApiError('Please sign in', 401);
  }
  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Tenant-ID': tenantId,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  }).catch(() => {
    // The browser's own words ("Failed to fetch") mean nothing to people.
    throw new ApiError('We could not reach the server. Check your internet connection and try again.', 0);
  });
  if (res.status === 401) {
    localStorage.removeItem('token');
    localStorage.removeItem('tenantId');
    window.location.replace('/signin');
    throw new ApiError('Your session has ended. Please sign in again.', 401);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = Array.isArray(data.message) ? data.message.join(', ') : data.message;
    const plain = message && message !== 'Internal server error' ? message : 'Something went wrong on our side. Please try again.';
    throw new ApiError(plain, res.status);
  }
  return data as T;
}


/** Saves a session returned by sign-up, sign-in or accepting an invite. */
export function saveSession(data: { token: string; tenantId: string; id: string }) {
  localStorage.setItem('token', data.token);
  localStorage.setItem('tenantId', data.tenantId);
  localStorage.setItem('userId', data.id);
}

export function clearSession() {
  localStorage.removeItem('token');
  localStorage.removeItem('tenantId');
  localStorage.removeItem('userId');
}
