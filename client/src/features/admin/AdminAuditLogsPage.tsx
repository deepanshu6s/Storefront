import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  InputField,
  LoadingState,
  SelectField,
} from '../../design-system/primitives';
import { ApiError, type PaginationMeta } from '../../lib/api';
import { useAuth } from '../auth/AuthContext';

interface AuditLogItem {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  actorType: 'USER' | 'SYSTEM_WORKER' | 'OUT_OF_BAND_OPERATOR';
  operatorIdentifier: string | null;
  authorizedBy: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  reason: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export function AdminAuditLogsPage() {
  const { apiRequest } = useAuth();
  const [actionFilter, setActionFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [actorTypeFilter, setActorTypeFilter] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({
    action: '',
    entityType: '',
    actorType: '',
  });
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '20' });
      if (appliedFilters.action) qs.set('action', appliedFilters.action);
      if (appliedFilters.entityType) qs.set('entityType', appliedFilters.entityType);
      if (appliedFilters.actorType) qs.set('actorType', appliedFilters.actorType);
      const res = await apiRequest<AuditLogItem[]>(`/admin/audit-logs?${qs}`);
      setItems(res.data);
      setPagination(res.meta.pagination ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, appliedFilters, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFilter = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedFilters({
      action: actionFilter.trim(),
      entityType: entityTypeFilter.trim(),
      actorType: actorTypeFilter,
    });
  };

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Immutable Trail</p>
          <h1 className="sf-section-title">Audit Logs</h1>
        </div>
      </div>

      <form
        onSubmit={handleFilter}
        className="sf-actions"
        style={{ marginBottom: '16px', alignItems: 'flex-end' }}
      >
        <InputField
          id="audit-action"
          label="Action"
          placeholder="e.g. VENDOR_APPLICATION_APPROVED"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
        />
        <InputField
          id="audit-entity"
          label="Entity type"
          placeholder="e.g. user, vendor_application"
          value={entityTypeFilter}
          onChange={(e) => setEntityTypeFilter(e.target.value)}
        />
        <SelectField
          id="audit-actor-type"
          label="Actor type"
          value={actorTypeFilter}
          onChange={(e) => setActorTypeFilter(e.target.value)}
        >
          <option value="">All types</option>
          <option value="USER">USER</option>
          <option value="SYSTEM_WORKER">SYSTEM_WORKER</option>
          <option value="OUT_OF_BAND_OPERATOR">OUT_OF_BAND_OPERATOR</option>
        </SelectField>
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>

      {error ? <Alert tone="error">{error}</Alert> : null}

      {loading ? (
        <LoadingState message="Loading audit logs..." />
      ) : items.length === 0 ? (
        <EmptyState
          title="No audit events found"
          description="No audit entries match the selected filters."
        />
      ) : (
        <>
          <div className="sf-table-wrap">
            <table className="sf-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Entity</th>
                  <th>State Change / Reason</th>
                </tr>
              </thead>
              <tbody>
                {items.map((log) => (
                  <tr key={log.id}>
                    <td className="tabular-nums">
                      {new Date(log.createdAt).toLocaleString('en-IN')}
                    </td>
                    <td>
                      <Badge tone="neutral">{log.action}</Badge>
                    </td>
                    <td>
                      <Badge
                        tone={log.actorType === 'OUT_OF_BAND_OPERATOR' ? 'warning' : 'neutral'}
                      >
                        {log.actorType}
                      </Badge>
                      <p className="sf-muted tabular-nums" style={{ margin: '4px 0 0' }}>
                        {log.actorType === 'OUT_OF_BAND_OPERATOR'
                          ? `${log.operatorIdentifier ?? '—'} (auth: ${log.authorizedBy ?? '—'})`
                          : (log.actorRole ?? log.actorId ?? '—')}
                      </p>
                    </td>
                    <td className="tabular-nums">
                      {log.entityType}:{log.entityId}
                    </td>
                    <td>
                      {log.reason ? (
                        <p style={{ margin: '0 0 6px' }}>
                          <strong>Reason:</strong> {log.reason}
                        </p>
                      ) : null}
                      {log.beforeState || log.afterState ? (
                        <pre className="sf-code-block">
                          {JSON.stringify(
                            { before: log.beforeState, after: log.afterState },
                            null,
                            2,
                          )}
                        </pre>
                      ) : (
                        <span className="sf-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pagination && pagination.totalPages > 1 ? (
            <div className="sf-actions" style={{ marginTop: '16px' }}>
              <Button
                variant="secondary"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous
              </Button>
              <span className="sf-muted tabular-nums">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
