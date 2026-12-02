'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card } from '@/components/ui';

interface Lead {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  source?: string;
  status: string;
  created_at: string;
}

export function LeadsView() {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [newLeadName, setNewLeadName] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const fetchLeads = async () => {
      try {
        const token = localStorage.getItem('token');
        const tenantId = localStorage.getItem('tenantId');

        if (!token || !tenantId) {
          router.push('/signup');
          return;
        }

        const response = await fetch('http://localhost:3001/leads', {
          headers: {
            'Authorization': `Bearer ${token}`,
            'X-Tenant-ID': tenantId,
          },
        });

        if (!response.ok) {
          throw new Error('Failed to fetch leads');
        }

        const data = await response.json();
        setLeads(data.leads || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch leads');
      } finally {
        setLoading(false);
      }
    };

    fetchLeads();
  }, [router]);

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadName.trim()) return;

    setCreating(true);
    try {
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId');

      const response = await fetch('http://localhost:3001/leads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
        body: JSON.stringify({ name: newLeadName }),
      });

      if (!response.ok) {
        throw new Error('Failed to create lead');
      }

      const newLead = await response.json();
      setLeads([newLead, ...leads]);
      setNewLeadName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create lead');
    } finally {
      setCreating(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-design">
        <div className="text-center py-12">
          <p className="text-ink-500">Loading leads...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Leads</h1>
          <p className="text-base text-ink-500">
            {leads.length} leads total
          </p>
        </div>
        <Button variant="primary" onClick={() => document.getElementById('new-lead-form')?.scrollIntoView()}>
          New lead
        </Button>
      </div>

      {error && (
        <div className="p-3 bg-critical-faint border border-critical-line rounded text-sm text-critical-strong">
          {error}
        </div>
      )}

      {/* Create lead form */}
      <Card id="new-lead-form" className="p-4">
        <h2 className="text-lg font-semibold mb-3">Add a new lead</h2>
        <form onSubmit={handleCreateLead} className="flex gap-2">
          <input
            type="text"
            value={newLeadName}
            onChange={(e) => setNewLeadName(e.target.value)}
            placeholder="Lead name"
            className="flex-1 px-3 py-2 border border-line rounded text-sm"
          />
          <Button
            type="submit"
            variant="primary"
            disabled={creating || !newLeadName.trim()}
          >
            {creating ? 'Creating...' : 'Add'}
          </Button>
        </form>
      </Card>

      {/* Leads list */}
      {leads.length === 0 ? (
        <Card className="p-8 text-center">
          <p className="text-md font-semibold">No leads yet</p>
          <p className="text-base text-ink-500 mt-1">Create your first lead above</p>
        </Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500 border-b border-line">
                <tr>
                  <th className="p-3 text-left font-medium">Name</th>
                  <th className="p-3 text-left font-medium">Email</th>
                  <th className="p-3 text-left font-medium">Phone</th>
                  <th className="p-3 text-left font-medium">Status</th>
                  <th className="p-3 text-left font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {leads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-surface-hover">
                    <td className="p-3 font-medium text-ink">{lead.name}</td>
                    <td className="p-3 text-ink-700">{lead.email || '—'}</td>
                    <td className="p-3 text-ink-700">{lead.phone || '—'}</td>
                    <td className="p-3">
                      <span className="inline-block rounded-full bg-info-subtle px-2 py-0.5 text-xs font-medium text-info-strong">
                        {lead.status}
                      </span>
                    </td>
                    <td className="p-3 text-ink-700">
                      {new Date(lead.created_at).toLocaleDateString('en-IN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
