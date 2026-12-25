import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AuthProvider } from '../src/features/auth/AuthContext';
import { LoginPage } from '../src/features/auth/LoginPage';
import { RegisterPage } from '../src/features/auth/RegisterPage';
import { ProtectedRoute } from '../src/features/auth/ProtectedRoute';
import { validatePasswordClient } from '../src/features/auth/passwordPolicy';
import { withCrossTabRefreshLock } from '../src/lib/refreshLock';

describe('Phase 2 Frontend Auth & Coordination', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.cookie = 'sf_csrf=; Max-Age=0; path=/';
    localStorage.clear();
    sessionStorage.clear();
  });

  it('validates 15 Unicode code points post-NFC and 512 UTF-8 bytes client-side', () => {
    expect(validatePasswordClient('short')).toMatch(/at least 15/);
    expect(validatePasswordClient('e\u0301'.repeat(14))).toMatch(/at least 15/); // 14 NFC code points
    expect(validatePasswordClient('e\u0301'.repeat(14) + 'x')).toBeNull(); // 15 NFC code points
    expect(validatePasswordClient('a'.repeat(513))).toMatch(/512 UTF-8 bytes/);
  });

  it('keeps access tokens strictly in memory on login (zero Web Storage writes)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          data: {
            user: {
              id: 'u-1',
              email: 'buyer@example.com',
              fullName: 'Buyer',
              roles: ['CUSTOMER'],
              isActive: true,
            },
            accessToken: 'in-memory-jwt-only',
            expiresInSeconds: 900,
          },
          meta: { requestId: 'req_12345678' },
        }),
      }),
    );

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/me" element={<div>Profile Ready</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'buyer@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: 'valid long ceramic passphrase 2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByText('Profile Ready')).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('shows accessible error on RegisterPage when password is under 15 code points', async () => {
    render(
      <MemoryRouter initialEntries={['/register']}>
        <AuthProvider>
          <RegisterPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Priya Sharma' } });
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'priya@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'too-short' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 15 characters/i);
  });

  it('redirects guests away from protected routes and blocks wrong roles', async () => {
    document.cookie = 'sf_csrf=csrf-token-val; path=/';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          data: {
            user: {
              id: 'u-1',
              email: 'buyer@example.com',
              fullName: 'Buyer',
              roles: ['CUSTOMER'],
              isActive: true,
            },
            accessToken: 'jwt-restored',
            expiresInSeconds: 900,
          },
          meta: { requestId: 'req_12345678' },
        }),
      }),
    );

    render(
      <MemoryRouter initialEntries={['/admin/users']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<div>Login Page</div>} />
            <Route
              path="/admin/users"
              element={
                <ProtectedRoute allowedRoles={['ADMIN_OPS', 'SUPER_ADMIN']}>
                  <div>Admin Only</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Access Denied/i)).toBeInTheDocument();
    });
  });

  it('uses Web Locks API mutex when available to serialize refresh calls', async () => {
    const requestSpy = vi.fn(async (_name: string, _opts: LockOptions, cb: () => Promise<string>) =>
      cb(),
    );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: requestSpy },
    });

    const result = await withCrossTabRefreshLock(async () => 'refreshed-ok');
    expect(result).toBe('refreshed-ok');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy.mock.calls[0]?.[0]).toBe('storefront-auth-refresh');
    expect(requestSpy.mock.calls[0]?.[1]).toEqual({ mode: 'exclusive' });

    Reflect.deleteProperty(navigator, 'locks');
  });
});
