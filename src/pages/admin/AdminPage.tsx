import React, { Suspense, lazy } from 'react';
import { useRouter } from '../../router';
import { AdminProtectedRoute } from '../../components/admin/AdminProtectedRoute';

const AdminLoginPage = lazy(() =>
  import('./AdminLoginPage').then((m) => ({ default: m.AdminLoginPage }))
);
const AdminOverviewPage = lazy(() =>
  import('./AdminOverviewPage').then((m) => ({ default: m.AdminOverviewPage }))
);
const AdminTripsPage = lazy(() =>
  import('./AdminTripsPage').then((m) => ({ default: m.AdminTripsPage }))
);
const AdminRidersPage = lazy(() =>
  import('./AdminRidersPage').then((m) => ({ default: m.AdminRidersPage }))
);
const AdminVerificationPage = lazy(() =>
  import('./AdminVerificationPage').then((m) => ({ default: m.AdminVerificationPage }))
);
const AdminCustomersPage = lazy(() =>
  import('./AdminCustomersPage').then((m) => ({ default: m.AdminCustomersPage }))
);
const AdminDisputesPage = lazy(() =>
  import('./AdminDisputesPage').then((m) => ({ default: m.AdminDisputesPage }))
);
const AdminMetricsPage = lazy(() =>
  import('./AdminMetricsPage').then((m) => ({ default: m.AdminMetricsPage }))
);
const AdminSettingsPage = lazy(() =>
  import('./AdminSettingsPage').then((m) => ({ default: m.AdminSettingsPage }))
);
const AdminPricingPage = lazy(() =>
  import('./AdminPricingPage').then((m) => ({ default: m.AdminPricingPage }))
);

const AdminRouteFallback: React.FC = () => (
  <div
    style={{
      minHeight: '50vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: '#475569',
      fontSize: '0.95rem',
      fontWeight: 600
    }}
  >
    Loading portal...
  </div>
);

export const AdminPage: React.FC = () => {
  const { currentPath } = useRouter();
  const lowerPath = currentPath.toLowerCase();
  const adminPath = lowerPath.startsWith('/portal/')
    ? lowerPath.slice('/portal'.length)
    : lowerPath === '/portal'
      ? '/'
      : lowerPath;

  // 1. Dedicated Admin Login Route (/portal/login or /login on admin subdomain)
  if (adminPath === '/login') {
    return (
      <Suspense fallback={<AdminRouteFallback />}>
        <AdminLoginPage />
      </Suspense>
    );
  }

  // 2. Trips & Analytics Route (/portal/trips and legacy /portal/orders)
  if (adminPath === '/trips' || adminPath === '/orders') {
    return (
      <AdminProtectedRoute pageTitle="Trips">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminTripsPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 3. Rider Fleet Route (/portal/riders)
  if (adminPath === '/riders') {
    return (
      <AdminProtectedRoute pageTitle="Riders">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminRidersPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 4. Dedicated Rider Verification Workspace (/portal/verification)
  if (adminPath === '/verification') {
    return (
      <AdminProtectedRoute pageTitle="Verification">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminVerificationPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 5. Customer Directory Route (/portal/customers)
  if (adminPath === '/customers') {
    return (
      <AdminProtectedRoute pageTitle="Customers">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminCustomersPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 6. Disputes & Complaints Management Route (/portal/disputes)
  if (adminPath === '/disputes') {
    return (
      <AdminProtectedRoute pageTitle="Disputes">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminDisputesPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 7. System Metrics & Audit Log Route (/portal/metrics)
  if (adminPath === '/metrics') {
    return (
      <AdminProtectedRoute pageTitle="System">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminMetricsPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 8. Areas & Pricing Route (/portal/pricing)
  if (adminPath === '/pricing') {
    return (
      <AdminProtectedRoute pageTitle="Pricing">
        {() => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminPricingPage />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 9. Settings & Architecture Route (/portal/settings)
  if (adminPath === '/settings') {
    return (
      <AdminProtectedRoute pageTitle="Settings">
        {(adminUser) => (
          <Suspense fallback={<AdminRouteFallback />}>
            <AdminSettingsPage adminUser={adminUser} />
          </Suspense>
        )}
      </AdminProtectedRoute>
    );
  }

  // 10. Default Admin Dashboard (/portal, /portal/dashboard, or / on admin subdomain)
  return (
    <AdminProtectedRoute pageTitle="Dashboard">
      {() => (
        <Suspense fallback={<AdminRouteFallback />}>
          <AdminOverviewPage />
        </Suspense>
      )}
    </AdminProtectedRoute>
  );
};

export {
  AdminLoginPage,
  AdminOverviewPage,
  AdminTripsPage,
  AdminRidersPage,
  AdminVerificationPage,
  AdminCustomersPage,
  AdminDisputesPage,
  AdminMetricsPage,
  AdminSettingsPage,
  AdminPricingPage
};
