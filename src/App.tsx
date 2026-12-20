import React, { useEffect, Suspense, lazy } from 'react';
import { RouterProvider, useRouter } from './router';
import { AppLayout } from './layouts/AppLayout';
import { CustomerPage } from './pages/customer/CustomerPage';
import { NotificationToast } from './components/common/NotificationToast';
import { PwaInstallBanner } from './components/common/PwaInstallBanner';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { pushNotificationService } from './services/firebase/pushNotificationService';
import { applyRouteSeo } from './utils/seo';

const RiderPage = lazy(() =>
  import('./pages/rider/RiderPage').then((m) => ({ default: m.RiderPage }))
);
const AdminPage = lazy(() =>
  import('./pages/admin/AdminPage').then((m) => ({ default: m.AdminPage }))
);

const RouteLoadingFallback: React.FC = () => (
  <div
    style={{
      minHeight: '60vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: '#475569',
      fontSize: '0.95rem',
      fontWeight: 600
    }}
  >
    Loading...
  </div>
);

const AppRoutes: React.FC = () => {
  const { currentPath } = useRouter();

  useEffect(() => {
    applyRouteSeo(currentPath);
  }, [currentPath]);

  useEffect(() => {
    // Defer Realtime push notification listener until after initial paint / idle
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      unsubscribe = pushNotificationService.initRealtimeSubscription();
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(start, { timeout: 1500 });
    } else {
      timeoutId = setTimeout(start, 800);
    }

    return () => {
      cancelled = true;
      if (idleId !== undefined && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (unsubscribe) {
        unsubscribe();
      }
    };
  }, []);

  // 1. PORTAL ROUTES (/portal, /portal/login, /portal/dashboard, /portal/orders, /portal/riders, /portal/customers, /portal/settings)
  if (currentPath === '/portal' || currentPath.startsWith('/portal/')) {
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <AdminPage />
      </Suspense>
    );
  }

  // 2. RIDER ROUTE (/rider)
  if (currentPath === '/rider' || currentPath.startsWith('/rider/')) {
    return (
      <AppLayout activeSection="rider">
        <Suspense fallback={<RouteLoadingFallback />}>
          <RiderPage />
        </Suspense>
      </AppLayout>
    );
  }

  // 3. CUSTOMER ROUTE (/)
  return (
    <AppLayout activeSection="customer">
      <CustomerPage />
    </AppLayout>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <RouterProvider>
        <AppRoutes />
        <NotificationToast />
        <PwaInstallBanner />
      </RouterProvider>
    </ErrorBoundary>
  );
};

export default App;
