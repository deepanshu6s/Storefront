import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { formatInrPaise } from '../design-system/currency';
import { Badge, Button, Card, SkipLink, type BadgeTone } from '../design-system/primitives';
import { fetchReadiness } from '../lib/api';
import { ErrorBoundary } from './ErrorBoundary';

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

const queryClient = new QueryClient();

export function AppShell() {
  return (
    <>
      <SkipLink targetId="main-content" />
      <header className="sf-header">
        <div className="sf-container sf-header-inner">
          <a className="sf-wordmark" href="#top">
            StoreFront
            <span className="sf-wordmark-dot" aria-hidden="true" />
          </a>
          <nav className="sf-nav" aria-label="Primary">
            <a href="#foundation">Foundation</a>
            <a href="#design-system">Design System</a>
            <a href="#invariants">Invariants</a>
          </nav>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <section id="foundation" className="sf-hero">
          <div className="sf-container sf-hero-grid">
            <div>
              <p className="sf-eyebrow">Phase 1 · Application Foundation</p>
              <h1>Curated Goods from Independent Vendors</h1>
              <p className="sf-hero-copy">
                Multi-vendor commerce backed by PostgreSQL 18 ACID inventory locking, Redis 7.4
                cache-aside fallback, and INR integer-paise precision. Storefront catalog, cart,
                checkout, and operations consoles roll out in Phases 2–6.
              </p>
              <div className="sf-actions">
                <a className="sf-btn sf-btn-primary" href="#design-system">
                  Explore Design System
                </a>
                <a className="sf-btn sf-btn-secondary" href="#invariants">
                  Architecture Invariants
                </a>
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
                    <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>
                      {swatch.role}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="sf-footer">
        <div className="sf-container sf-footer-inner">
          <span>StoreFront · Portfolio & Technical Demonstration (INR only)</span>
          <span className="tabular-nums">Phase 1 Foundation Shell</span>
        </div>
      </footer>
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AppShell />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
