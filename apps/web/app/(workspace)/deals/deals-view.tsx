'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card } from '@/components/ui';

interface Pipeline {
  id: string;
  name: string;
  is_default: boolean;
}

interface Stage {
  id: string;
  name: string;
  position: number;
}

interface Deal {
  id: string;
  name: string;
  stage_id: string;
  value?: number;
  win_probability?: number;
  owner_id?: string;
  status: string;
  created_at: string;
}

interface PipelineWithStages extends Pipeline {
  stages: Stage[];
}

/** "1,50,000" or "1500.50" rupees -> paise; null when blank or not a number. */
function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,s]/g, '');
  if (!cleaned) return null;
  const rupees = Number(cleaned);
  return Number.isFinite(rupees) && rupees >= 0 ? Math.round(rupees * 100) : null;
}

export function DealsView() {
  const router = useRouter();
  const [currentPipeline, setCurrentPipeline] = useState<PipelineWithStages | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showNewDealForm, setShowNewDealForm] = useState(false);
  const [newDeal, setNewDeal] = useState({ name: '', value: '' });
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');

  const loadPipeline = useCallback(async (pipelineId: string) => {
    try {
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId') ?? '';

      const response = await fetch(`/api/deals/pipelines/${pipelineId}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
      });

      if (!response.ok) throw new Error('Failed to load pipeline');

      const pipeline = await response.json();
      setCurrentPipeline(pipeline);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pipeline');
    }
  }, []);

  const fetchPipelines = useCallback(async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId') ?? '';

      if (!token || !tenantId) {
        router.push('/signup');
        return;
      }

      const response = await fetch('/api/deals/pipelines', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
      });

      if (!response.ok) throw new Error('Failed to fetch pipelines');

      const pipelinesList = await response.json();

      const defaultPipeline = pipelinesList.find((p: Pipeline) => p.is_default) || pipelinesList[0];
      if (defaultPipeline) {
        await loadPipeline(defaultPipeline.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch pipelines');
    } finally {
      setLoading(false);
    }
  }, [router, loadPipeline]);

  const fetchDeals = useCallback(async () => {
    if (!currentPipeline) return;

    try {
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId') ?? '';

      const response = await fetch(`/api/deals/pipeline/${currentPipeline.id}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
      });

      if (!response.ok) throw new Error('Failed to fetch deals');

      const dealsList = await response.json();
      setDeals(dealsList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch deals');
    }
  }, [currentPipeline]);

  // Loading data from the API is what these effects are for.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchPipelines();
  }, [fetchPipelines]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchDeals();
  }, [fetchDeals]);

  const handleCreateDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeal.name.trim() || !currentPipeline) return;

    setCreating(true);
    try {
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId') ?? '';

      const response = await fetch('/api/deals', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
        body: JSON.stringify({
          name: newDeal.name,
          pipeline_id: currentPipeline.id,
          value: parseRupeesToPaise(newDeal.value),
        }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create deal');
      }

      setNewDeal({ name: '', value: '' });
      setShowNewDealForm(false);
      await fetchDeals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create deal');
    } finally {
      setCreating(false);
    }
  };

  const handleMoveDeal = async (dealId: string, newStageId: string) => {
    try {
      const token = localStorage.getItem('token');
      const tenantId = localStorage.getItem('tenantId') ?? '';

      const response = await fetch(`/api/deals/${dealId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          'X-Tenant-ID': tenantId,
        },
        body: JSON.stringify({ stage_id: newStageId }),
      });
      if (!response.ok) throw new Error('Failed to move deal');

      await fetchDeals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to move deal');
    }
  };

  const getDealsByStage = (stageId: string): Deal[] => {
    const q = query.trim().toLowerCase();
    return deals.filter(d =>
      d.stage_id === stageId && (!q || d.name.toLowerCase().includes(q))
    );
  };

  const getTotalValue = (stageId: string): number => {
    return getDealsByStage(stageId).reduce((sum, d) => sum + (d.value || 0), 0);
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-design">
        <div className="text-center py-12">
          <p className="text-ink-500">Loading deals...</p>
        </div>
      </div>
    );
  }

  if (!currentPipeline) {
    return (
      <div className="mx-auto max-w-design">
        <div className="text-center py-12">
          <p className="text-ink-500">No pipelines available</p>
        </div>
      </div>
    );
  }

  const totalValue = deals.reduce((sum, d) => sum + (d.value || 0), 0);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">{currentPipeline.name}</h1>
          <p className="text-base text-ink-500">
            {deals.length} deals · ₹{(totalValue / 100).toLocaleString('en-IN')}
          </p>
        </div>
        <Button variant="primary" onClick={() => setShowNewDealForm(true)}>
          New deal
        </Button>
      </div>

      {error && (
        <div className="p-3 bg-critical-faint border border-critical-line rounded text-sm text-critical-strong">
          {error}
        </div>
      )}

      <input
        type="text"
        placeholder="Search deals..."
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="px-3 py-2 border border-line rounded text-sm w-72"
      />

      {showNewDealForm && (
        <Card className="p-4">
          <form onSubmit={handleCreateDeal} className="space-y-3">
            <input
              type="text"
              value={newDeal.name}
              onChange={(e) => setNewDeal({ ...newDeal, name: e.target.value })}
              placeholder="Deal name *"
              className="w-full px-3 py-2 border border-line rounded text-sm"
              required
            />
            <input
              type="number"
              value={newDeal.value}
              onChange={(e) => setNewDeal({ ...newDeal, value: e.target.value })}
              placeholder="Value (₹)"
              className="w-full px-3 py-2 border border-line rounded text-sm"
            />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={creating || !newDeal.name.trim()}>
                {creating ? 'Creating...' : 'Create deal'}
              </Button>
              <Button type="button" onClick={() => setShowNewDealForm(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      <div className="overflow-x-auto">
        <div className="inline-flex gap-4 w-full pb-4" style={{ minWidth: 'min-content' }}>
          {currentPipeline.stages.map(stage => {
            const stageDeals = getDealsByStage(stage.id);
            const stageValue = getTotalValue(stage.id);
            return (
              <div key={stage.id} className="flex-shrink-0 w-80 bg-surface-subtle rounded-lg p-3">
                <div className="mb-3">
                  <h3 className="font-semibold text-sm">{stage.name}</h3>
                  <p className="text-xs text-ink-500 mt-1">
                    {stageDeals.length} deals · ₹{(stageValue / 100).toLocaleString('en-IN')}
                  </p>
                </div>

                <div className="space-y-2">
                  {stageDeals.map(deal => (
                    <Card key={deal.id} className="p-3 cursor-pointer hover:shadow-md transition-shadow">
                      <p className="font-medium text-sm text-ink">{deal.name}</p>
                      {deal.value && (
                        <p className="text-xs text-primary font-semibold mt-1">
                          ₹{(deal.value / 100).toLocaleString('en-IN')}
                        </p>
                      )}
                      {deal.win_probability && (
                        <p className="text-xs text-ink-500 mt-1">{deal.win_probability}% win</p>
                      )}

                      <div className="flex gap-1 mt-2 flex-wrap">
                        {currentPipeline.stages
                          .filter(s => s.id !== stage.id)
                          .slice(0, 2)
                          .map(nextStage => (
                            <button
                              key={nextStage.id}
                              onClick={() => handleMoveDeal(deal.id, nextStage.id)}
                              className="text-xs px-2 py-1 bg-info-subtle text-info-strong rounded hover:bg-info-faint"
                            >
                              {`→ ${nextStage.name}`}
                            </button>
                          ))}
                      </div>
                    </Card>
                  ))}

                  {stageDeals.length === 0 && (
                    <div className="text-center py-8 text-ink-500 text-sm">
                      No deals
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
