import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  InputField,
  LoadingState,
  SelectField,
  TextareaField,
} from '../../design-system/primitives';
import { ApiError } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { useAuth } from '../auth/AuthContext';

interface VendorApplication {
  id: string;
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

export function VendorApplyPage() {
  const { apiRequest, hasRole } = useAuth();
  const isVendor = hasRole('VENDOR');

  const [applications, setApplications] = useState<VendorApplication[]>([]);
  const [proposedStoreName, setProposedStoreName] = useState('');
  const [businessEmail, setBusinessEmail] = useState('');
  const [originStateCode, setOriginStateCode] = useState('MH');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiRequest<VendorApplication[]>('/vendor/applications/me');
      setApplications(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load application status.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasPending = applications.some((a) => a.status === 'PENDING');
  const hasApproved = applications.some((a) => a.status === 'APPROVED') || isVendor;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setSubmitting(true);
    try {
      await apiRequest('/vendor/applications', {
        method: 'POST',
        body: {
          proposedStoreName: proposedStoreName.trim(),
          businessEmail: businessEmail.trim(),
          originStateCode,
          description: description.trim(),
        },
      });
      setProposedStoreName('');
      setBusinessEmail('');
      setDescription('');
      setMessage('Vendor application submitted for admin review.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit application.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="sf-container sf-page">
        <LoadingState message="Checking vendor application status..." />
      </div>
    );
  }

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">Seller Onboarding</p>
          <h1 className="sf-section-title">Become a StoreFront Vendor</h1>
        </div>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      <div className="sf-grid-2">
        <Card title="Application Status">
          {applications.length === 0 ? (
            <p className="sf-muted">
              You have not submitted a vendor application yet. Once approved, your account retains{' '}
              <code className="tabular-nums">CUSTOMER</code> access and gains{' '}
              <code className="tabular-nums">VENDOR</code> plus one active store.
            </p>
          ) : (
            <div className="sf-stack">
              {applications.map((app) => (
                <div
                  key={app.id}
                  style={{
                    paddingBottom: '12px',
                    borderBottom: '1px solid var(--border-default)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '4px',
                    }}
                  >
                    <strong>{app.proposedStoreName}</strong>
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
                  </div>
                  <p className="sf-muted" style={{ margin: '0 0 4px' }}>
                    {app.originState} ({app.originStateCode}) · {app.businessEmail}
                  </p>
                  <p className="sf-muted" style={{ margin: 0 }}>
                    {app.description}
                  </p>
                  {app.reviewNotes ? (
                    <Alert tone={app.status === 'REJECTED' ? 'error' : 'info'}>
                      <strong>Review notes:</strong> {app.reviewNotes}
                    </Alert>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Submit New Application">
          {hasApproved ? (
            <Alert tone="success">
              Your account is already approved as a vendor. StoreFront enforces one owned store per
              vendor account.
            </Alert>
          ) : hasPending ? (
            <Alert tone="warning">
              You already have a pending application under review. Duplicate pending submissions are
              blocked.
            </Alert>
          ) : (
            <form className="sf-form" onSubmit={(e) => void handleSubmit(e)}>
              <InputField
                id="vendor-store-name"
                label="Proposed store name"
                required
                minLength={2}
                maxLength={100}
                value={proposedStoreName}
                onChange={(e) => setProposedStoreName(e.target.value)}
              />
              <InputField
                id="vendor-business-email"
                label="Business contact email"
                type="email"
                required
                value={businessEmail}
                onChange={(e) => setBusinessEmail(e.target.value)}
              />
              <SelectField
                id="vendor-origin-state"
                label="Origin State / UT"
                value={originStateCode}
                onChange={(e) => setOriginStateCode(e.target.value)}
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </SelectField>
              <TextareaField
                id="vendor-description"
                label="Store description"
                required
                minLength={10}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Submitting...' : 'Submit application'}
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
