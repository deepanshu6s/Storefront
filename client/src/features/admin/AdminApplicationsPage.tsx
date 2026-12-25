import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  LoadingState,
  Modal,
  TextareaField,
} from '../../design-system/primitives';
import { ApiError, type PaginationMeta } from '../../lib/api';
import { useAuth } from '../auth/AuthContext';

interface VendorApplication {
  id: string;
  userId: string;
  proposedStoreName: string;
  businessEmail: string;
  originState: string;
  originStateCode: string;
  description: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewNotes: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

const STATUS_TABS: Array<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'> = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'ALL',
];

export function AdminApplicationsPage() {
  const { apiRequest } = useAuth();
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>(
    'PENDING',
  );
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<VendorApplication[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [selected, setSelected] = useState<{
    app: VendorApplication;
    mode: 'APPROVE' | 'REJECT';
  } | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [acting, setActing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter !== 'ALL') {
        qs.set('status', statusFilter);
      }
      const res = await apiRequest<VendorApplication[]>(`/admin/vendor-applications?${qs}`);
      setItems(res.data);
      setPagination(res.meta.pagination ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load applications.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, page, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDecision = async () => {
    if (!selected) return;
    setError(null);
    setMessage(null);
    if (selected.mode === 'REJECT' && reviewNotes.trim().length < 5) {
      setError('Rejection requires review notes of at least 5 characters.');
      return;
    }
    setActing(true);
    try {
      if (selected.mode === 'APPROVE') {
        await apiRequest(`/admin/vendor-applications/${selected.app.id}/approve`, {
          method: 'POST',
          body: reviewNotes.trim() ? { reviewNotes: reviewNotes.trim() } : {},
        });
        setMessage(
          `Approved ${selected.app.proposedStoreName}. VENDOR role granted (CUSTOMER retained) and ACTIVE store created.`,
        );
      } else {
        await apiRequest(`/admin/vendor-applications/${selected.app.id}/reject`, {
          method: 'POST',
          body: { reviewNotes: reviewNotes.trim() },
        });
        setMessage(`Rejected ${selected.app.proposedStoreName}.`);
      }
      setSelected(null);
      setReviewNotes('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process decision.');
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Admin Governance</p>
          <h1 className="sf-section-title">Vendor Applications</h1>
        </div>
      </div>

      <div className="sf-tabs" role="tablist" aria-label="Filter applications by status">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={statusFilter === tab}
            className={`sf-tab ${statusFilter === tab ? 'sf-tab-active' : ''}`}
            onClick={() => {
              setStatusFilter(tab);
              setPage(1);
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      {loading ? (
        <LoadingState message="Loading vendor applications..." />
      ) : items.length === 0 ? (
        <EmptyState
          title="No applications found"
          description={`There are no vendor applications matching ${statusFilter}.`}
        />
      ) : (
        <>
          <div className="sf-table-wrap">
            <table className="sf-table">
              <thead>
                <tr>
                  <th>Proposed Store</th>
                  <th>Origin</th>
                  <th>Contact</th>
                  <th>Status</th>
                  <th>Submitted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((app) => (
                  <tr key={app.id}>
                    <td>
                      <strong>{app.proposedStoreName}</strong>
                      <p className="sf-muted" style={{ margin: '4px 0 0' }}>
                        {app.description}
                      </p>
                    </td>
                    <td>
                      {app.originState} ({app.originStateCode})
                    </td>
                    <td className="tabular-nums">{app.businessEmail}</td>
                    <td>
                      <Badge
                        tone={
                          app.status === 'APPROVED'
                            ? 'success'
                            : app.status === 'REJECTED'
                              ? 'error'
                              : 'warning'
                        }
                      >
                        {app.status}
                      </Badge>
                    </td>
                    <td className="tabular-nums">
                      {new Date(app.createdAt).toLocaleDateString('en-IN')}
                    </td>
                    <td>
                      {app.status === 'PENDING' ? (
                        <div className="sf-actions">
                          <Button
                            size="sm"
                            onClick={() => {
                              setReviewNotes('');
                              setSelected({ app, mode: 'APPROVE' });
                            }}
                          >
                            Approve
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => {
                              setReviewNotes('');
                              setSelected({ app, mode: 'REJECT' });
                            }}
                          >
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <span className="sf-muted">{app.reviewNotes ?? 'Reviewed'}</span>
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

      {selected ? (
        <Modal
          title={`${selected.mode === 'APPROVE' ? 'Approve' : 'Reject'} ${selected.app.proposedStoreName}`}
          onClose={() => setSelected(null)}
        >
          <p className="sf-muted">
            {selected.mode === 'APPROVE'
              ? 'This atomically creates an ACTIVE store, adds VENDOR (preserving CUSTOMER), and writes an immutable audit entry.'
              : 'Provide a clear reason for rejecting this application. This is logged in audit_logs.'}
          </p>
          <TextareaField
            id="review-notes"
            label={
              selected.mode === 'REJECT' ? 'Rejection reason (required)' : 'Review notes (optional)'
            }
            required={selected.mode === 'REJECT'}
            value={reviewNotes}
            onChange={(e) => setReviewNotes(e.target.value)}
          />
          <div className="sf-actions" style={{ marginTop: '16px' }}>
            <Button
              variant={selected.mode === 'REJECT' ? 'danger' : 'primary'}
              disabled={acting}
              onClick={() => void handleDecision()}
            >
              {acting
                ? 'Submitting...'
                : selected.mode === 'APPROVE'
                  ? 'Confirm approval'
                  : 'Confirm rejection'}
            </Button>
            <Button variant="secondary" onClick={() => setSelected(null)}>
              Cancel
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
