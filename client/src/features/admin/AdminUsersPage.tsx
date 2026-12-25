import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  TextareaField,
} from '../../design-system/primitives';
import { ApiError, type PaginationMeta } from '../../lib/api';
import { useAuth, type UserRole } from '../auth/AuthContext';

interface AdminUserItem {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  roles: UserRole[];
  createdAt: string;
}

type ModalAction =
  | { kind: 'STATUS'; target: AdminUserItem; nextActive: boolean }
  | { kind: 'ROLE'; target: AdminUserItem; action: 'GRANT' | 'REVOKE' };

export function AdminUsersPage() {
  const { apiRequest, user: currentUser, hasRole } = useAuth();
  const isSuperAdmin = hasRole('SUPER_ADMIN');

  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [page, setPage] = useState(1);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [modal, setModal] = useState<ModalAction | null>(null);
  const [reason, setReason] = useState('');
  const [acting, setActing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '20' });
      if (appliedSearch) qs.set('search', appliedSearch);
      if (roleFilter) qs.set('role', roleFilter);
      const res = await apiRequest<AdminUserItem[]>(`/admin/users?${qs}`);
      setUsers(res.data);
      setPagination(res.meta.pagination ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, appliedSearch, page, roleFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(search.trim());
  };

  const canToggleStatus = (target: AdminUserItem): boolean => {
    if (target.id === currentUser?.id) return false;
    if (target.roles.includes('SUPER_ADMIN') && target.isActive) return false;
    if (
      !isSuperAdmin &&
      (target.roles.includes('ADMIN_OPS') || target.roles.includes('SUPER_ADMIN'))
    ) {
      return false;
    }
    return true;
  };

  const canManageAdminOps = (target: AdminUserItem): boolean => {
    return isSuperAdmin && target.id !== currentUser?.id;
  };

  const handleConfirm = async () => {
    if (!modal) return;
    setError(null);
    setMessage(null);
    if (reason.trim().length < 5) {
      setError('Provide a reason of at least 5 characters.');
      return;
    }
    setActing(true);
    try {
      if (modal.kind === 'STATUS') {
        await apiRequest(`/admin/users/${modal.target.id}/status`, {
          method: 'PATCH',
          body: { isActive: modal.nextActive, reason: reason.trim() },
        });
        setMessage(
          `${modal.target.email} ${modal.nextActive ? 'activated' : 'deactivated (all sessions revoked)'}.`,
        );
      } else {
        await apiRequest(`/admin/users/${modal.target.id}/roles`, {
          method: 'PATCH',
          body: { role: 'ADMIN_OPS', action: modal.action, reason: reason.trim() },
        });
        setMessage(
          `ADMIN_OPS ${modal.action === 'GRANT' ? 'granted to' : 'revoked from'} ${modal.target.email}.`,
        );
      }
      setModal(null);
      setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to apply change.');
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Admin Governance</p>
          <h1 className="sf-section-title">Users &amp; Roles</h1>
        </div>
      </div>

      <form
        onSubmit={handleSearch}
        className="sf-actions"
        style={{ marginBottom: '16px', alignItems: 'flex-end' }}
      >
        <div style={{ minWidth: '240px' }}>
          <InputField
            id="user-search"
            label="Search users"
            placeholder="Name or email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div style={{ minWidth: '180px' }}>
          <SelectField
            id="user-role-filter"
            label="Role"
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All roles</option>
            <option value="CUSTOMER">CUSTOMER</option>
            <option value="VENDOR">VENDOR</option>
            <option value="ADMIN_OPS">ADMIN_OPS</option>
            <option value="SUPER_ADMIN">SUPER_ADMIN</option>
          </SelectField>
        </div>
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </form>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      {loading ? (
        <LoadingState message="Loading users..." />
      ) : users.length === 0 ? (
        <EmptyState
          title="No users matched"
          description="Try clearing the search or role filter."
        />
      ) : (
        <>
          <div className="sf-table-wrap">
            <table className="sf-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Roles</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const hasAdminOps = u.roles.includes('ADMIN_OPS');
                  return (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.fullName}</strong>
                        <p className="sf-muted tabular-nums" style={{ margin: '2px 0 0' }}>
                          {u.email}
                        </p>
                      </td>
                      <td>
                        <div className="sf-actions">
                          {u.roles.map((r) => (
                            <Badge key={r} tone={r === 'SUPER_ADMIN' ? 'warning' : 'neutral'}>
                              {r}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td>
                        <Badge tone={u.isActive ? 'success' : 'error'}>
                          {u.isActive ? 'ACTIVE' : 'INACTIVE'}
                        </Badge>
                      </td>
                      <td>
                        <div className="sf-actions">
                          {canToggleStatus(u) ? (
                            <Button
                              variant={u.isActive ? 'danger' : 'secondary'}
                              size="sm"
                              onClick={() => {
                                setReason('');
                                setModal({ kind: 'STATUS', target: u, nextActive: !u.isActive });
                              }}
                            >
                              {u.isActive ? 'Deactivate' : 'Activate'}
                            </Button>
                          ) : (
                            <span className="sf-muted">Protected</span>
                          )}
                          {canManageAdminOps(u) ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setReason('');
                                setModal({
                                  kind: 'ROLE',
                                  target: u,
                                  action: hasAdminOps ? 'REVOKE' : 'GRANT',
                                });
                              }}
                            >
                              {hasAdminOps ? 'Revoke ADMIN_OPS' : 'Grant ADMIN_OPS'}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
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

      {modal ? (
        <Modal
          title={
            modal.kind === 'STATUS'
              ? `${modal.nextActive ? 'Activate' : 'Deactivate'} ${modal.target.email}`
              : `${modal.action === 'GRANT' ? 'Grant' : 'Revoke'} ADMIN_OPS for ${modal.target.email}`
          }
          onClose={() => setModal(null)}
        >
          <p className="sf-muted">
            {modal.kind === 'STATUS' && !modal.nextActive
              ? 'Deactivating revokes all active refresh sessions immediately and logs an audit entry.'
              : 'All administrative changes are recorded in immutable audit_logs.'}
          </p>
          <TextareaField
            id="admin-action-reason"
            label="Reason (required)"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="sf-actions" style={{ marginTop: '16px' }}>
            <Button
              variant={modal.kind === 'STATUS' && !modal.nextActive ? 'danger' : 'primary'}
              disabled={acting}
              onClick={() => void handleConfirm()}
            >
              {acting ? 'Saving...' : 'Confirm'}
            </Button>
            <Button variant="secondary" onClick={() => setModal(null)}>
              Cancel
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
