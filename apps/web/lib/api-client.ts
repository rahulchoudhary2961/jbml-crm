export async function apiFetch(endpoint: string, options?: RequestInit) {
  const token = localStorage.getItem('token');
  const tenantId = localStorage.getItem('tenantId');

  const headers = new Headers(options?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (tenantId) headers.set('X-Tenant-ID', tenantId);

  const res = await fetch(endpoint, { ...options, headers });

  if (res.status === 401) {
    localStorage.removeItem('token');
    localStorage.removeItem('tenantId');
    window.location.href = '/signin';
    throw new Error('Unauthorized');
  }

  if (!res.ok) {
    throw new Error(`API error: ${res.status}`);
  }

  return res.json();
}
