import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  Alert,
  Badge,
  Button,
  Card,
  InputField,
  LoadingState,
} from '../../design-system/primitives';
import { ApiError } from '../../lib/api';
import { useAuth, type UserRole } from '../auth/AuthContext';
import { PASSWORD_MIN_CODE_POINTS, validatePasswordClient } from '../auth/passwordPolicy';

interface ProfileData {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  roles: UserRole[];
  store: { id: string; name: string; slug: string; status: string } | null;
  createdAt: string;
}

export function ProfilePage() {
  const { apiRequest, clearSessionLocal } = useAuth();
  const navigate = useNavigate();

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [fullName, setFullName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await apiRequest<ProfileData>('/me');
        if (active) {
          setProfile(res.data);
          setFullName(res.data.fullName);
        }
      } catch (err) {
        if (active) setError(err instanceof ApiError ? err.message : 'Failed to load profile.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [apiRequest]);

  const handleSaveName = async (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    setError(null);
    setSaving(true);
    try {
      const res = await apiRequest<ProfileData>('/me', {
        method: 'PATCH',
        body: { fullName: fullName.trim() },
      });
      setProfile(res.data);
      setMessage('Profile name updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    setError(null);
    const pwErr = validatePasswordClient(newPassword);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/me', {
        method: 'PATCH',
        body: { currentPassword, newPassword },
      });
      clearSessionLocal();
      void navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change password.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="sf-container sf-page">
        <LoadingState message="Loading profile..." />
      </div>
    );
  }

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Account</p>
          <h1 className="sf-section-title">Your Profile</h1>
        </div>
        <div className="sf-actions">
          <Link className="sf-btn sf-btn-secondary sf-btn-sm" to="/me/sessions">
            Sessions
          </Link>
          <Link className="sf-btn sf-btn-secondary sf-btn-sm" to="/me/addresses">
            Addresses
          </Link>
          <Link className="sf-btn sf-btn-secondary sf-btn-sm" to="/vendor/apply">
            Vendor Application
          </Link>
        </div>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      <div className="sf-grid-2">
        <Card title="Profile Details">
          {profile ? (
            <div className="sf-stack" style={{ marginBottom: '20px' }}>
              <div className="sf-status-row">
                <span className="sf-muted">Email</span>
                <span className="tabular-nums">{profile.email}</span>
              </div>
              <div className="sf-status-row">
                <span className="sf-muted">Roles</span>
                <span className="sf-actions">
                  {profile.roles.map((r) => (
                    <Badge key={r} tone={r === 'SUPER_ADMIN' ? 'warning' : 'success'}>
                      {r}
                    </Badge>
                  ))}
                </span>
              </div>
              {profile.store ? (
                <div className="sf-status-row">
                  <span className="sf-muted">Vendor Store</span>
                  <span>
                    {profile.store.name}{' '}
                    <Badge tone={profile.store.status === 'ACTIVE' ? 'success' : 'error'}>
                      {profile.store.status}
                    </Badge>
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          <form className="sf-form" onSubmit={(e) => void handleSaveName(e)}>
            <InputField
              id="profile-name"
              label="Full name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Button type="submit" disabled={saving}>
              Save name
            </Button>
          </form>
        </Card>

        <Card title="Change Password">
          <p className="sf-muted">
            Changing your password revokes all active sessions across devices and requires signing
            in again.
          </p>
          <form className="sf-form" onSubmit={(e) => void handleChangePassword(e)}>
            <InputField
              id="current-password"
              label="Current password"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <InputField
              id="new-password"
              label="New password"
              type="password"
              autoComplete="new-password"
              required
              hint={`Minimum ${PASSWORD_MIN_CODE_POINTS} characters (Unicode & spaces allowed, max 512 UTF-8 bytes).`}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <Button type="submit" variant="secondary" disabled={saving}>
              Update password &amp; sign out
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
