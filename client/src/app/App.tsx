import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { formatInrPaise } from '../design-system/currency';
import {
  Badge,
  Button,
  Card,
  LoadingState,
  SkipLink,
  type BadgeTone,
} from '../design-system/primitives';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';
import { ProtectedRoute } from '../features/auth/ProtectedRoute';
import { fetchReadiness } from '../lib/api';
import { ErrorBoundary } from './ErrorBoundary';

const LoginPage = lazy(() =>
  import('../features/auth/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const RegisterPage = lazy(() =>
  import('../features/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const ProfilePage = lazy(() =>
  import('../features/account/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const SessionsPage = lazy(() =>
  import('../features/account/SessionsPage').then((m) => ({ default: m.SessionsPage })),
);
const AddressesPage = lazy(() =>
  import('../features/account/AddressesPage').then((m) => ({ default: m.AddressesPage })),
);
const VendorApplyPage = lazy(() =>
  import('../features/vendor/VendorApplyPage').then((m) => ({ default: m.VendorApplyPage })),
);
const AdminApplicationsPage = lazy(() =>
  import('../features/admin/AdminApplicationsPage').then((m) => ({
    default: m.AdminApplicationsPage,
  })),
);
const AdminUsersPage = lazy(() =>
  import('../features/admin/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage })),
);
const AdminAuditLogsPage = lazy(() =>
  import('../features/admin/AdminAuditLogsPage').then((m) => ({ default: m.AdminAuditLogsPage })),
);

const PALETTE_SWATCHES = [
  { name: 'Deep Teal', hex: '#30525C', role: 'Primary anchor & CTAs' },
  { name: 'Sea Teal', hex: '#09A1A1', role: 'Interactive accents & focus' },
  { name: 'Ocean Blue', hex: '#5484A4', role: 'Secondary & data series' },
  { name: 'Soft Blue', hex: '#ACC0D3', role: 'Subtle highlight tint' },
  { name: 'Warm Sand', hex: '#F6C992', role: 'Editorial warmth & warning tint' },
  { name: 'Dusty Rose', hex: '#D396A6', role: 'Muted accent & alert tint' },
];

function toneForStatus(status: string | undefined): BadgeTone {
  if (status === 'ok' || status === 'up') return 'success';
  if (status === 'degraded' || status === 'disabled') return 'warning';
  if (status === 'unavailable' || status === 'down') return 'error';
  return 'neutral';
}

function HealthStatusCard() {
  const { data, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: ['health', 'ready'],
    queryFn: fetchReadiness,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  return (
    <Card title="Live Service Readiness">
      <dl className="sf-status-rows">
        <div className="sf-status-row">
          <dt>API Readiness</dt>
          <dd>
            {isPending ? (
              <Badge tone="neutral">Checking...</Badge>
            ) : isError ? (
              <Badge tone="error">Unreachable</Badge>
            ) : (
              <Badge tone={toneForStatus(data?.status)}>{data?.status}</Badge>
            )}
          </dd>
        </div>
        <div className="sf-status-row">
          <dt>PostgreSQL 18</dt>
          <dd>
            {data ? (
              <Badge tone={toneForStatus(data.checks.postgres.status)}>
                {data.checks.postgres.status} ({data.checks.postgres.latencyMs}ms)
              </Badge>
            ) : (
              <Badge tone="neutral">—</Badge>
            )}
          </dd>
        </div>
        <div className="sf-status-row">
          <dt>Redis 7.4 (Cache-Only)</dt>
          <dd>
            {data ? (
              <Badge tone={toneForStatus(data.checks.redis.status)}>
                {data.checks.redis.status}
              </Badge>
            ) : (
              <Badge tone="neutral">—</Badge>
            )}
          </dd>
        </div>
      </dl>
      <div style={{ marginTop: '16px' }}>
        <Button variant="secondary" onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? 'Checking...' : 'Re-check Readiness'}
        </Button>
      </div>
    </Card>
  );
}

function HomePage() {
  return (
    <>
      <section id="foundation" className="sf-hero">
        <div className="sf-container sf-hero-grid">
          <div>
            <p className="sf-eyebrow">Phase 2 · Auth, RBAC &amp; Governance</p>
            <h1>Curated Goods from Independent Vendors</h1>
            <p className="sf-hero-copy">
              Multi-vendor commerce backed by PostgreSQL 18 ACID inventory locking, Redis 7.4
              cache-aside fallback, and INR integer-paise precision. Storefront catalog, cart,
              checkout, and operations consoles roll out in Phases 3–6.
            </p>
            <div className="sf-actions">
              <Link className="sf-btn sf-btn-primary" to="/register">
                Create Account
              </Link>
              <Link className="sf-btn sf-btn-secondary" to="/login">
                Sign In
              </Link>
            </div>
          </div>
          <HealthStatusCard />
        </div>
      </section>

      <section id="invariants" className="sf-band">
        <div className="sf-container sf-grid-3">
          <Card title="INR Paise Precision">
            <p className="sf-section-subtitle" style={{ marginBottom: '8px' }}>
              Formatted via <code className="tabular-nums">BigInt</code> without IEEE-754 float
              rounding (<code className="tabular-nums">OD-08</code>).
            </p>
            <p className="tabular-nums" style={{ margin: 0, fontWeight: 600 }}>
              {formatInrPaise('125000')} · {formatInrPaise('99999999999999999')}
            </p>
          </Card>
          <Card title="PostgreSQL Source of Truth">
            <p className="sf-section-subtitle" style={{ margin: 0 }}>
              Raw parameterized <code className="tabular-nums">pg</code> SQL and{' '}
              <code className="tabular-nums">node-pg-migrate</code> schema with 15 composite
              ownership FKs and append-only ledgers (<code className="tabular-nums">OD-01</code>).
            </p>
          </Card>
          <Card title="Graceful Cache Fallback">
            <p className="sf-section-subtitle" style={{ margin: 0 }}>
              Redis is strictly cache-only. If Redis is unavailable, catalog reads fall back to
              PostgreSQL and readiness reports <code className="tabular-nums">degraded</code> (
              <code className="tabular-nums">OD-07</code>).
            </p>
          </Card>
        </div>
      </section>

      <section id="design-system" className="sf-section surface-subtle">
        <div className="sf-container">
          <h2 className="sf-section-title">Seashell Garnet Afternoon</h2>
          <p className="sf-section-subtitle">
            Editorial palette tokens verified for WCAG 2.2 AA contrast pairings.
          </p>
          <div className="sf-swatches">
            {PALETTE_SWATCHES.map((swatch) => (
              <article key={swatch.hex} className="sf-swatch">
                <div
                  className="sf-swatch-chip"
                  style={{ backgroundColor: swatch.hex }}
                  aria-hidden="true"
                />
                <div className="sf-swatch-meta">
                  <span className="sf-swatch-name">{swatch.name}</span>
                  <span className="sf-swatch-hex">{swatch.hex}</span>
                  <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>{swatch.role}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}

function HeaderNav() {
  const { isAuthenticated, hasAnyRole, logout } = useAuth();
  const isAdmin = hasAnyRole('ADMIN_OPS', 'SUPER_ADMIN');

  return (
    <header className="sf-header">
      <div className="sf-container sf-header-inner">
        <Link className="sf-wordmark" to="/">
          StoreFront
          <span className="sf-wordmark-dot" aria-hidden="true" />
        </Link>
        <nav className="sf-nav" aria-label="Primary">
          <Link to="/">Home</Link>
          {!isAuthenticated ? (
            <>
              <Link to="/login">Sign in</Link>
              <Link to="/register">Register</Link>
            </>
          ) : (
            <>
              <Link to="/me">Profile</Link>
              <Link to="/me/addresses">Addresses</Link>
              <Link to="/vendor/apply">Sell</Link>
              {isAdmin ? (
                <>
                  <Link to="/admin/applications">Applications</Link>
                  <Link to="/admin/users">Users</Link>
                  <Link to="/admin/audit-logs">Audit Logs</Link>
                </>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => void logout()}>
                Sign out
              </Button>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export function AppShell() {
  return (
    <>
      <SkipLink targetId="main-content" />
      <HeaderNav />

      <main id="main-content" tabIndex={-1}>
        <Suspense
          fallback={
            <div className="sf-container sf-page">
              <LoadingState message="Loading page..." />
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route
              path="/me"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/me/sessions"
              element={
                <ProtectedRoute>
                  <SessionsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/me/addresses"
              element={
                <ProtectedRoute allowedRoles={['CUSTOMER', 'VENDOR']}>
                  <AddressesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/vendor/apply"
              element={
                <ProtectedRoute allowedRoles={['CUSTOMER', 'VENDOR']}>
                  <VendorApplyPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/applications"
              element={
                <ProtectedRoute allowedRoles={['ADMIN_OPS', 'SUPER_ADMIN']}>
                  <AdminApplicationsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/users"
              element={
                <ProtectedRoute allowedRoles={['ADMIN_OPS', 'SUPER_ADMIN']}>
                  <AdminUsersPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/audit-logs"
              element={
                <ProtectedRoute allowedRoles={['ADMIN_OPS', 'SUPER_ADMIN']}>
                  <AdminAuditLogsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="*"
              element={
                <div className="sf-container sf-page sf-page-narrow">
                  <Card title="Page not found">
                    <p className="sf-muted">The requested StoreFront page does not exist.</p>
                    <Link className="sf-btn sf-btn-secondary" to="/">
                      Return home
                    </Link>
                  </Card>
                </div>
              }
            />
          </Routes>
        </Suspense>
      </main>

      <footer className="sf-footer">
        <div className="sf-container sf-footer-inner">
          <span>StoreFront · Portfolio &amp; Technical Demonstration (INR only)</span>
          <span className="tabular-nums">Phase 2 Auth &amp; Governance</span>
        </div>
      </footer>
    </>
  );
}

const queryClient = new QueryClient();

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <AppShell />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
