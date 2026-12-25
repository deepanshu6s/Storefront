import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';

describe('StoreFront Phase 1 App Shell', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders accessible skip link, landmarks, design palette, and live readiness state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          status: 'ok',
          checks: {
            postgres: { status: 'up', latencyMs: 3 },
            redis: { status: 'up', latencyMs: 1 },
          },
          timestamp: new Date().toISOString(),
        }),
      }),
    );

    render(<App />);

    expect(screen.getByRole('link', { name: /skip to main content/i })).toHaveAttribute(
      'href',
      '#main-content',
    );
    expect(screen.getByRole('navigation', { name: /primary/i })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /curated goods from independent vendors/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Seashell Garnet Afternoon/i)).toBeInTheDocument();
    expect(await screen.findByText(/up \(3ms\)/i)).toBeInTheDocument();
  });
});
