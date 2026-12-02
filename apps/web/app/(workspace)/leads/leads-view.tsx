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
  owner_id?: string;
  created_at: string;
  updated_at?: string;
}

type TabType = 'all' | 'my' | 'hot' | 'unassigned' | 'duplicates';

export function LeadsView() {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<TabType>('all');
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  const [showNewLeadForm, setShowNewLeadForm] = useState(false);
  const [newLead, setNewLead] = useState({ name: '', email: '', phone: '' });
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    fetchLeads();
  }, [activeTab]);

  const fetchLeads = async () => {
    try {
      setLoading(true);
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
      setSelectedLeads(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch leads');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLead.name.trim()) return;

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
        body: JSON.stringify(newLead),
      });

      if (!response.ok) {
        throw new Error('Failed to create lead');
      }

      const created = await response.json();
      setLeads([created, ...leads]);
      setNewLead({ name: '', email: '', phone: '' });
      setShowNewLeadForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create lead');
    } finally {
      setCreating(false);
    }
  };

  const toggleLeadSelection = (leadId: string) => {
    const newSelected = new Set(selectedLeads);
    if (newSelected.has(leadId)) {
      newSelected.delete(leadId);
    } else {
      newSelected.add(leadId);
    }
    setSelectedLeads(newSelected);
  };

  const toggleAllSelection = () => {
    if (selectedLeads.size === leads.length) {
      setSelectedLeads(new Set());
    } else {
      setSelectedLeads(new Set(leads.map(l => l.id)));
    }
  };

  const getTabCount = (tab: TabType): number => {
    switch (tab) {
      case 'my':
        return leads.filter(l => l.owner_id).length;
      case 'hot':
        return leads.filter(l => l.status === 'hot').length;
      case 'unassigned':
        return leads.filter(l => !l.owner_id).length;
      case 'duplicates':
        return 0; // TODO: implement duplicate detection
      default:
        return leads.length;
    }
  };

  const getFilteredLeads = (): Lead[] => {
    switch (activeTab) {
      case 'my':
        return leads.filter(l => l.owner_id);
      case 'hot':
        return leads.filter(l => l.status === 'hot');
      case 'unassigned':
        return leads.filter(l => !l.owner_id);
      case 'duplicates':
        return []; // TODO: implement duplicate detection
      default:
        return leads;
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

  const filteredLeads = getFilteredLeads();

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Leads</h1>
          <p className="text-base text-ink-500">
            {leads.length} leads · {leads.filter(l => l.created_at && new Date(l.created_at).getTime() > Date.now() - 7 * 24 * 60 * 60 * 1000).length} new this week
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary">Import from Excel</Button>
          <Button variant="secondary">Lead forms</Button>
          <Button variant="primary" onClick={() => setShowNewLeadForm(true)}>
            New lead
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-critical-faint border border-critical-line rounded text-sm text-critical-strong">
          {error}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-4 border-b border-line">
        {(['all', 'my', 'hot', 'unassigned', 'duplicates'] as const).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab
                ? 'border-primary text-primary'
                : 'border-transparent text-ink-700 hover:text-ink'
            }`}
          >
            {tab === 'all' && `All leads`}
            {tab === 'my' && `My leads`}
            {tab === 'hot' && `Hot`}
            {tab === 'unassigned' && `Unassigned`}
            {tab === 'duplicates' && `Duplicates`}
            <span className="ml-2 text-ink-500 text-xs font-normal">{getTabCount(tab)}</span>
          </button>
        ))}
      </div>

      {/* New lead form */}
      {showNewLeadForm && (
        <Card className="p-4">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-lg font-semibold">Add a new lead</h2>
            <button
              onClick={() => setShowNewLeadForm(false)}
              className="text-ink-500 hover:text-ink text-xl leading-none"
            >
              ×
            </button>
          </div>
          <form onSubmit={handleCreateLead} className="space-y-3">
            <input
              type="text"
              value={newLead.name}
              onChange={(e) => setNewLead({ ...newLead, name: e.target.value })}
              placeholder="Lead name *"
              className="w-full px-3 py-2 border border-line rounded text-sm"
              required
            />
            <input
              type="email"
              value={newLead.email}
              onChange={(e) => setNewLead({ ...newLead, email: e.target.value })}
              placeholder="Email"
              className="w-full px-3 py-2 border border-line rounded text-sm"
            />
            <input
              type="tel"
              value={newLead.phone}
              onChange={(e) => setNewLead({ ...newLead, phone: e.target.value })}
              placeholder="Phone"
              className="w-full px-3 py-2 border border-line rounded text-sm"
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                variant="primary"
                disabled={creating || !newLead.name.trim()}
              >
                {creating ? 'Creating...' : 'Create lead'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowNewLeadForm(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Bulk actions */}
      {selectedLeads.size > 0 && (
        <div className="bg-ink p-3 rounded flex gap-2 items-center text-white text-sm">
          <span>{selectedLeads.size} selected</span>
          <Button variant="ghost" size="sm">Assign to...</Button>
          <Button variant="ghost" size="sm">Change status</Button>
          <Button variant="ghost" size="sm">Convert to deal</Button>
          <Button variant="ghost" size="sm">Send WhatsApp</Button>
          <Button variant="ghost" size="sm">Delete</Button>
        </div>
      )}

      {/* Leads table */}
      {filteredLeads.length === 0 ? (
        <Card className="p-12 text-center">
          <p className="text-lg font-semibold">No leads</p>
          <p className="text-base text-ink-500 mt-1">
            {activeTab === 'all' ? 'Create your first lead above' : 'No leads in this view'}
          </p>
        </Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500 border-b border-line">
                <tr>
                  <th className="p-3 text-left w-10">
                    <input
                      type="checkbox"
                      checked={selectedLeads.size === filteredLeads.length && filteredLeads.length > 0}
                      onChange={toggleAllSelection}
                      className="rounded border-line"
                    />
                  </th>
                  <th className="p-3 text-left font-medium">Lead</th>
                  <th className="p-3 text-left font-medium">Source</th>
                  <th className="p-3 text-left font-medium">Status</th>
                  <th className="p-3 text-left font-medium">Owner</th>
                  <th className="p-3 text-left font-medium">Phone</th>
                  <th className="p-3 text-left font-medium">Est. value</th>
                  <th className="p-3 text-left font-medium">Created</th>
                  <th className="p-3 text-left font-medium">Next step</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredLeads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-surface-hover">
                    <td className="p-3">
                      <input
                        type="checkbox"
                        checked={selectedLeads.has(lead.id)}
                        onChange={() => toggleLeadSelection(lead.id)}
                        className="rounded border-line"
                      />
                    </td>
                    <td className="p-3">
                      <div>
                        <p className="font-medium text-ink">{lead.name}</p>
                        {lead.email && <p className="text-xs text-ink-500">{lead.email}</p>}
                      </div>
                    </td>
                    <td className="p-3 text-ink-700">{lead.source || '—'}</td>
                    <td className="p-3">
                      <span className={`inline-block rounded px-2 py-1 text-xs font-medium ${
                        lead.status === 'new' ? 'bg-info-subtle text-info-strong' :
                        lead.status === 'contacted' ? 'bg-success-subtle text-success-strong' :
                        lead.status === 'qualified' ? 'bg-success-faint text-success-strong' :
                        'bg-surface-subtle text-ink-500'
                      }`}>
                        {lead.status}
                      </span>
                    </td>
                    <td className="p-3 text-ink-700">{lead.owner_id ? 'Assigned' : 'Unassigned'}</td>
                    <td className="p-3 text-ink-700">{lead.phone ? lead.phone.replace(/(\d{2})(?=\d{4})/, '••') : '—'}</td>
                    <td className="p-3 text-ink-700">—</td>
                    <td className="p-3 text-ink-700">
                      {new Date(lead.created_at).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric'
                      })}
                    </td>
                    <td className="p-3 text-ink-700 text-xs">—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Pagination */}
      {filteredLeads.length > 0 && (
        <div className="flex justify-between items-center text-sm">
          <p className="text-ink-500">1–{Math.min(10, filteredLeads.length)} of {filteredLeads.length}</p>
          <div className="flex gap-2">
            <Button variant="secondary" disabled>Previous</Button>
            <Button variant="secondary">Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
