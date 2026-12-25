import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { Card, LoadingState } from '../../design-system/primitives';
import { useAuth, type UserRole } from './AuthContext';

export function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles?: UserRole[];
  children: ReactNode;
}) {
  const { isInitializing, isAuthenticated, hasAnyRole } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="sf-container sf-page">
        <LoadingState message="Restoring your session..." />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (allowedRoles && allowedRoles.length > 0 && !hasAnyRole(...allowedRoles)) {
    return (
      <div className="sf-container sf-page sf-page-narrow">
        <Card title="Access Denied">
          <p className="sf-muted">
            You do not have permission to view this page. Contact an administrator if you believe
            this is an error.
          </p>
          <div style={{ marginTop: '16px' }}>
            <Link className="sf-btn sf-btn-secondary" to="/">
              Return to StoreFront
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
