import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  InputField,
  LoadingState,
  SelectField,
} from '../../design-system/primitives';
import { ApiError } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { useAuth } from '../auth/AuthContext';

interface Address {
  id: string;
  label: string;
  recipientName: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  stateCode: string;
  postalCode: string;
  countryCode: string;
  phone: string;
  isDefault: boolean;
}

const EMPTY_FORM = {
  label: '',
  recipientName: '',
  line1: '',
  line2: '',
  city: '',
  stateCode: 'MH',
  postalCode: '',
  phone: '',
  isDefault: false,
};

export function AddressesPage() {
  const { apiRequest } = useAuth();
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadAddresses = useCallback(async () => {
    setError(null);
    try {
      const res = await apiRequest<Address[]>('/me/addresses');
      setAddresses(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load saved addresses.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest]);

  useEffect(() => {
    void loadAddresses();
  }, [loadAddresses]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      await apiRequest('/me/addresses', {
        method: 'POST',
        body: {
          label: form.label.trim(),
          recipientName: form.recipientName.trim(),
          line1: form.line1.trim(),
          line2: form.line2.trim() ? form.line2.trim() : null,
          city: form.city.trim(),
          stateCode: form.stateCode,
          postalCode: form.postalCode.trim(),
          countryCode: 'IN',
          phone: form.phone.trim(),
          isDefault: form.isDefault,
        },
      });
      setForm(EMPTY_FORM);
      setMessage('Delivery address saved.');
      await loadAddresses();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save address.');
    } finally {
      setSaving(false);
    }
  };

  const handleSetDefault = async (addressId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/me/addresses/${addressId}`, {
        method: 'PATCH',
        body: { isDefault: true },
      });
      setMessage('Default delivery address updated.');
      await loadAddresses();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update default address.');
    }
  };

  const handleDelete = async (addressId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/me/addresses/${addressId}`, { method: 'DELETE' });
      setMessage('Address deleted.');
      await loadAddresses();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete address.');
    }
  };

  if (loading) {
    return (
      <div className="sf-container sf-page">
        <LoadingState message="Loading saved addresses..." />
      </div>
    );
  }

  return (
    <div className="sf-container sf-page">
      <div className="sf-page-header">
        <div>
          <p className="sf-eyebrow">India Delivery Book</p>
          <h1 className="sf-section-title">Saved Addresses</h1>
        </div>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      <div className="sf-grid-2">
        <div className="sf-stack">
          {addresses.length === 0 ? (
            <EmptyState
              title="No saved addresses yet"
              description="Add an Indian delivery address (6-digit PIN code) to prepare for checkout."
            />
          ) : (
            addresses.map((addr) => (
              <Card key={addr.id}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '8px',
                  }}
                >
                  <strong>{addr.label}</strong>
                  {addr.isDefault ? <Badge tone="success">Default</Badge> : null}
                </div>
                <p style={{ margin: '0 0 4px' }}>{addr.recipientName}</p>
                <p className="sf-muted" style={{ margin: '0 0 4px' }}>
                  {addr.line1}
                  {addr.line2 ? `, ${addr.line2}` : ''}
                </p>
                <p className="sf-muted tabular-nums" style={{ margin: '0 0 4px' }}>
                  {addr.city}, {addr.state} ({addr.stateCode}) — {addr.postalCode},{' '}
                  {addr.countryCode}
                </p>
                <p className="sf-muted tabular-nums" style={{ margin: '0 0 12px' }}>
                  {addr.phone}
                </p>
                <div className="sf-actions">
                  {!addr.isDefault ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleSetDefault(addr.id)}
                    >
                      Set default
                    </Button>
                  ) : null}
                  <Button variant="danger" size="sm" onClick={() => void handleDelete(addr.id)}>
                    Delete
                  </Button>
                </div>
              </Card>
            ))
          )}
        </div>

        <Card title="Add Indian Delivery Address">
          <form className="sf-form" onSubmit={(e) => void handleCreate(e)}>
            <InputField
              id="addr-label"
              label="Label"
              placeholder="Home, Studio, Office"
              required
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
            />
            <InputField
              id="addr-recipient"
              label="Recipient name"
              required
              value={form.recipientName}
              onChange={(e) => setForm({ ...form, recipientName: e.target.value })}
            />
            <InputField
              id="addr-line1"
              label="Address line 1"
              required
              value={form.line1}
              onChange={(e) => setForm({ ...form, line1: e.target.value })}
            />
            <InputField
              id="addr-line2"
              label="Address line 2 (optional)"
              value={form.line2}
              onChange={(e) => setForm({ ...form, line2: e.target.value })}
            />
            <InputField
              id="addr-city"
              label="City"
              required
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
            />
            <SelectField
              id="addr-state"
              label="State / Union Territory"
              value={form.stateCode}
              onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
            >
              {INDIAN_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name} ({s.code})
                </option>
              ))}
            </SelectField>
            <InputField
              id="addr-pin"
              label="6-digit PIN code"
              inputMode="numeric"
              maxLength={6}
              required
              value={form.postalCode}
              onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
            />
            <InputField
              id="addr-phone"
              label="Indian phone number"
              placeholder="+919876543210"
              required
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
            <label className="sf-checkbox-row">
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
              />
              Set as default delivery address
            </label>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : 'Save address'}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
