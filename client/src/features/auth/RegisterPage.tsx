import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Alert, Button, Card, InputField } from '../../design-system/primitives';
import { ApiError } from '../../lib/api';
import { useAuth } from './AuthContext';
import {
  countCodePointsClient,
  normalizePasswordClient,
  PASSWORD_MIN_CODE_POINTS,
  validatePasswordClient,
} from './passwordPolicy';

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const normalizedLength = countCodePointsClient(normalizePasswordClient(password));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFieldError(null);

    if (!fullName.trim()) {
      setError('Please enter your full name.');
      return;
    }
    const passwordErr = validatePasswordClient(password);
    if (passwordErr) {
      setFieldError(passwordErr);
      return;
    }

    setIsSubmitting(true);
    try {
      await register(email.trim(), password, fullName.trim());
      void navigate('/me', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to create your account right now. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="sf-container sf-page sf-page-narrow">
      <Card title="Create your StoreFront account">
        <p className="sf-section-subtitle">
          Every new account begins with the <code className="tabular-nums">CUSTOMER</code> role.
          Approved vendors retain customer shopping access.
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <form className="sf-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <InputField
            id="register-name"
            label="Full name"
            type="text"
            autoComplete="name"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
          />
          <InputField
            id="register-email"
            label="Email address"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <InputField
            id="register-password"
            label="Password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setFieldError(null);
            }}
            hint={`Use at least ${PASSWORD_MIN_CODE_POINTS} characters (spaces and Unicode allowed, max 512 UTF-8 bytes; ${normalizedLength} entered). Common passwords are rejected.`}
            error={fieldError ?? undefined}
          />
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Creating account...' : 'Create account'}
          </Button>
        </form>
        <p className="sf-muted" style={{ marginTop: '16px', marginBottom: 0 }}>
          Already have an account? <Link to="/login">Sign in</Link>.
        </p>
      </Card>
    </div>
  );
}
