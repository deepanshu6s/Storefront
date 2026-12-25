import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Button, EmptyState, LoadingState } from '../../design-system/primitives';
import { ApiError } from '../../lib/api';
import { useAuth } from '../auth/AuthContext';

interface SessionItem {
  id: string;
  familyId: string;
  deviceInfo: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

export function SessionsPage() {
  const { apiRequest, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setError(null);
    try {
      const res = await apiRequest<SessionItem[]>('/me/sessions');
      setSessions(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load active sessions.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRevoke = async (sessionId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/me/sessions/${sessionId}`, { method: 'DELETE' });
      setMessage('Session revoked.');
      await loadSessions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke session.');
    }
  };

  const handleLogoutAll = async () => {
    setError(null);
    await logoutAll();
    void navigate('/login', { replace: true });
  };

  if (loading) {
    return (
      <div className="sf-container sf-page">
        <LoadingState message="Loading active sessions..." />
      </div>
    );
  }

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Security</p>
          <h1 className="sf-section-title">Active Sessions</h1>
        </div>
        <Button variant="danger" onClick={() => void handleLogoutAll()}>
          Sign out all devices
        </Button>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      {sessions.length === 0 ? (
        <EmptyState
          title="No active sessions"
          description="There are no active refresh sessions associated with your account."
        />
      ) : (
        <div className="sf-table-wrap">
          <table className="sf-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>IP Address</th>
                <th>Created</th>
                <th>Expires</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>{s.deviceInfo ?? 'Unknown device'}</td>
                  <td className="tabular-nums">{s.ipAddress ?? '—'}</td>
                  <td className="tabular-nums">{new Date(s.createdAt).toLocaleString('en-IN')}</td>
                  <td className="tabular-nums">{new Date(s.expiresAt).toLocaleString('en-IN')}</td>
                  <td>
                    <Button variant="secondary" size="sm" onClick={() => void handleRevoke(s.id)}>
                      Revoke
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
