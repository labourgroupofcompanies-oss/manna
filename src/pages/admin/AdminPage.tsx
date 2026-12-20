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

  // 1. Dedicated Admin Login Route
  if (currentPath === '/portal/login') {
    return (
      <Suspense fallback={<AdminRouteFallback />}>
        <AdminLoginPage />
      </Suspense>
    );
  }

  // 2. Trips & Analytics Route (/admin/trips and legacy /admin/orders)
  if (currentPath === '/portal/trips' || currentPath === '/portal/orders') {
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

  // 3. Rider Fleet Route (/admin/riders)
  if (currentPath === '/portal/riders') {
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

  // 4. Dedicated Rider Verification Workspace (/admin/verification)
  if (currentPath === '/portal/verification') {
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

  // 5. Customer Directory Route (/admin/customers)
  if (currentPath === '/portal/customers') {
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

  // 6. Disputes & Complaints Management Route (/admin/disputes)
  if (currentPath === '/portal/disputes') {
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

  // 7. System Metrics & Audit Log Route (/admin/metrics)
  if (currentPath === '/portal/metrics') {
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
  if (currentPath === '/portal/pricing') {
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

  // 9. Settings & Architecture Route (/admin/settings)
  if (currentPath === '/portal/settings') {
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

  // 10. Default Admin Dashboard (/admin or /admin/dashboard)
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
