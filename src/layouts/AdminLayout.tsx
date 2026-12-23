import React, { useState, useEffect, useRef } from 'react';
import { useRouter, Link } from '../router';
import { adminService, pushNotificationService } from '../services';
import type { AdminUser, PushNotificationRecord } from '../types';
import './AdminLayout.css';
import './AdminDarkText.css';

interface AdminLayoutProps {
  children: React.ReactNode;
  adminUser: AdminUser;
  title?: string;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ children, adminUser, title = 'Admin Console' }) => {
  const { currentPath, navigate } = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined' || !window.localStorage) return 'light';
    try {
      const saved = window.localStorage.getItem('meyourm_admin_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore
    }
    return 'light';
  });

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem('meyourm_admin_theme', next);
        }
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Push notifications state
  const notifWrapRef = useRef<HTMLDivElement>(null);
  const [notifDropdownOpen, setNotifDropdownOpen] = useState(false);

  // Close notifications dropdown when clicking/tapping outside or pressing Escape
  useEffect(() => {
    if (!notifDropdownOpen) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (notifWrapRef.current && target && !notifWrapRef.current.contains(target)) {
        setNotifDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNotifDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [notifDropdownOpen]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [recentNotifs, setRecentNotifs] = useState<PushNotificationRecord[]>([]);
  const [pushEnabled, setPushEnabled] = useState(
    typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted'
  );

  useEffect(() => {
    const loadNotifs = () => {
      pushNotificationService.getNotificationHistory({ recipientType: 'admin', limit: 15 }).then((list) => {
        setRecentNotifs(list);
        try {
          const lastRead = typeof window !== 'undefined' ? window.localStorage.getItem('manna_admin_notif_last_read_at') : null;
          const lastReadMs = lastRead ? new Date(lastRead).getTime() : 0;
          const unread = list.filter((item) => new Date(item.createdAt).getTime() > lastReadMs).length;
          setUnreadCount(unread);
        } catch {
          setUnreadCount(list.length > 0 ? 1 : 0);
        }
      });
    };

    loadNotifs();

    const unsubscribe = pushNotificationService.subscribe((n) => {
      setUnreadCount((c) => c + 1);
      setRecentNotifs((prev) => [
        {
          id: `toast-${Date.now()}`,
          recipientType: 'admin',
          title: n.title,
          body: n.body,
          orderReference: n.orderReference,
          data: n.data,
          status: 'sent',
          createdAt: new Date().toISOString()
        },
        ...prev
      ]);
    });

    return unsubscribe;
  }, []);

  const handleEnableAdminPush = async () => {
    const res = await pushNotificationService.registerAdminNotifications();
    if (res.success) {
      setPushEnabled(true);
    }
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await adminService.logoutAdmin();
      navigate('/portal/login', { replace: true });
    } catch {
      setIsLoggingOut(false);
    }
  };

  // 8 required navigation sections with Font Awesome icons
  const navItems = [
    { path: '/portal/dashboard', alias: '/portal', label: 'Dashboard', icon: 'fa-solid fa-gauge-high' },
    { path: '/portal/trips', alias: '/portal/orders', label: 'Trips', icon: 'fa-solid fa-route' },
    { path: '/portal/pricing', label: 'Pricing', icon: 'fa-solid fa-tags' },
    { path: '/portal/riders', label: 'Riders', icon: 'fa-solid fa-motorcycle' },
    { path: '/portal/verification', label: 'Verification', icon: 'fa-solid fa-shield-halved' },
    { path: '/portal/customers', label: 'Customers', icon: 'fa-solid fa-users' },
    { path: '/portal/disputes', label: 'Disputes', icon: 'fa-solid fa-scale-balanced' },
    { path: '/portal/metrics', label: 'System', icon: 'fa-solid fa-chart-line' },
    { path: '/portal/settings', label: 'Settings', icon: 'fa-solid fa-gear' }
  ];

  // Mobile Bottom Bar Primary 4 items + "More"
  const mobilePrimaryTabs = [
    { path: '/portal/dashboard', alias: '/portal', label: 'Dashboard', icon: 'fa-solid fa-gauge-high' },
    { path: '/portal/trips', alias: '/portal/orders', label: 'Trips', icon: 'fa-solid fa-route' },
    { path: '/portal/riders', label: 'Riders', icon: 'fa-solid fa-motorcycle' },
    { path: '/portal/verification', label: 'Verify', icon: 'fa-solid fa-shield-halved' }
  ];

  // The remaining 4 secondary tabs shown in the "More" drawer
  const mobileSecondaryTabs = [
    { path: '/portal/pricing', label: 'Pricing', icon: 'fa-solid fa-tags', desc: 'Areas and fares' },
    { path: '/portal/customers', label: 'Customers', icon: 'fa-solid fa-users', desc: 'Customer numbers' },
    { path: '/portal/disputes', label: 'Disputes', icon: 'fa-solid fa-scale-balanced', desc: 'Complaints' },
    { path: '/portal/metrics', label: 'System', icon: 'fa-solid fa-chart-line', desc: 'Health and logs' },
    { path: '/portal/settings', label: 'Settings', icon: 'fa-solid fa-gear', desc: 'Account and alerts' }
  ];

  const normalizeAdminNavPath = (path: string) => {
    const lower = path.toLowerCase();
    if (lower.startsWith('/portal/')) return lower.slice('/portal'.length);
    if (lower === '/portal') return '/dashboard';
    if (lower === '/') return '/dashboard';
    return lower;
  };

  const isNavActive = (itemPath: string, alias?: string) => {
    const currentNorm = normalizeAdminNavPath(currentPath);
    const itemNorm = normalizeAdminNavPath(itemPath);
    if (currentNorm === itemNorm) return true;
    if (alias && currentNorm === normalizeAdminNavPath(alias)) return true;
    if (currentNorm.startsWith(itemNorm + '/')) return true;
    return false;
  };

  const isMoreActive = mobileSecondaryTabs.some((tab) => isNavActive(tab.path));

  return (
    <div
      className={`admin-layout-root ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}
      data-admin-theme={theme}
    >
      {/* Mobile Backdrop for full sidebar or More drawer */}
      {(mobileMenuOpen || mobileMoreOpen) && (
        <div
          className="admin-mobile-backdrop"
          onClick={() => {
            setMobileMenuOpen(false);
            setMobileMoreOpen(false);
          }}
          aria-hidden="true"
        />
      )}

      {/* Admin Desktop/Tablet Sidebar */}
      <aside className={`admin-sidebar ${mobileMenuOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="admin-sidebar-header">
          <div className="admin-brand">
            <span className="admin-brand-icon">
              <img src="/meyourm-mark.png" alt="Meyourm" className="admin-brand-logo-img" />
            </span>
            {!sidebarCollapsed && (
              <div>
                <div className="admin-brand-title">Meyourm</div>
                <span className="admin-badge-owner">Admin Portal</span>
              </div>
            )}
          </div>
          {/* Mobile close button */}
          {mobileMenuOpen ? (
            <button
              type="button"
              className="admin-mobile-close-btn"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close Navigation"
            >
              <i className="fa-solid fa-xmark" />
            </button>
          ) : (
            <button
              type="button"
              className="admin-desktop-collapse-btn"
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label="Toggle sidebar collapse"
            >
              <i className={`fa-solid ${sidebarCollapsed ? 'fa-arrow-right' : 'fa-arrow-left'}`} />
            </button>
          )}
        </div>

        <nav className="admin-nav">
          {navItems.map((item) => {
            const active = isNavActive(item.path, item.alias);
            return (
              <Link
                key={item.path}
                href={item.path}
                className={`admin-nav-item ${active ? 'active' : ''}`}
                onClick={() => setMobileMenuOpen(false)}
                title={sidebarCollapsed ? item.label : undefined}
              >
                <span className="admin-nav-icon">
                  <i className={item.icon} />
                </span>
                {!sidebarCollapsed && <span className="admin-nav-label">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="admin-sidebar-footer">
          <div className="admin-user-info">
            <div className="admin-user-email" title={adminUser.email}>
              {sidebarCollapsed ? adminUser.email.charAt(0).toUpperCase() : adminUser.email}
            </div>
            {!sidebarCollapsed && (
              <div className="admin-user-role">
                Admin
              </div>
            )}
          </div>

          <button
            type="button"
            className="admin-logout-btn"
            onClick={handleLogout}
            disabled={isLoggingOut}
            title="Sign Out"
          >
            <i className="fa-solid fa-arrow-right-from-bracket" />
            {!sidebarCollapsed && <span>{isLoggingOut ? 'Signing out...' : 'Sign Out'}</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="admin-main-wrap">
        <header className="admin-topbar">
          <div className="admin-topbar-left">
            <button
              type="button"
              className="admin-mobile-toggle"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Open Navigation Menu"
            >
              <i className="fa-solid fa-bars" />
            </button>
            <div className="admin-heading-wrap">
              <img src="/meyourm-mark.png" alt="Meyourm" className="admin-mobile-logo-icon" />
              <h1 className="admin-page-heading">{title}</h1>
            </div>
          </div>

          <div className="admin-topbar-right">
            <button
              type="button"
              className="admin-theme-toggle"
              onClick={handleToggleTheme}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              <i className={`fa-solid ${theme === 'dark' ? 'fa-sun' : 'fa-moon'}`} />
              <span className="admin-theme-toggle-label">
                {theme === 'dark' ? 'Light' : 'Dark'}
              </span>
            </button>

            <div className="admin-live-indicator" title="System operational in real-time">
              <span className="admin-pulse-dot" />
              <span className="admin-live-text">Live</span>
            </div>

            {/* Notification Bell */}
            <div className="admin-notif-bell-wrap" ref={notifWrapRef}>
              <button
                type="button"
                className="admin-notif-bell-btn"
                aria-expanded={notifDropdownOpen}
                aria-haspopup="true"
                onClick={() => {
                  const nextOpen = !notifDropdownOpen;
                  setNotifDropdownOpen(nextOpen);
                  setUnreadCount(0);
                  try {
                    if (typeof window !== 'undefined') {
                      window.localStorage.setItem('manna_admin_notif_last_read_at', new Date().toISOString());
                    }
                  } catch {
                    // ignore storage error
                  }
                  if (nextOpen) {
                    pushNotificationService.getNotificationHistory({ recipientType: 'admin', limit: 15 }).then((list) => {
                      setRecentNotifs(list);
                    });
                  }
                }}
                title="Push Notifications"
                aria-label="View recent push notifications"
              >
                <i className="fa-solid fa-bell" />
                {unreadCount > 0 && <span className="admin-notif-count">{unreadCount}</span>}
              </button>

              {notifDropdownOpen && (
                <div className="admin-notif-dropdown">
                  <div className="admin-notif-header">
                    <strong>Notifications</strong>
                    <button
                      type="button"
                      className="admin-notif-enable-btn"
                      onClick={handleEnableAdminPush}
                    >
                      {pushEnabled ? '🔔 Active' : 'Enable Push'}
                    </button>
                  </div>
                  <div className="admin-notif-list">
                    {recentNotifs.length === 0 ? (
                      <div className="admin-notif-empty">Nothing new</div>
                    ) : (
                      recentNotifs.slice(0, 8).map((n) => {
                        const isDeposit =
                          (n.data && n.data.type === 'manual_topup_request') ||
                          n.title.toLowerCase().includes('top-up') ||
                          n.title.toLowerCase().includes('deposit') ||
                          n.body.toLowerCase().includes('txid') ||
                          n.body.toLowerCase().includes('payment id');
                        const isDelivered = n.data?.type === 'order_completed_admin';
                        const isOrderAlert =
                          n.data?.type === 'new_order_admin' ||
                          n.data?.type === 'order_accepted_admin' ||
                          isDelivered;
                        const targetUrl =
                          (n.data && typeof n.data.click_action === 'string' && n.data.click_action) ||
                          (isDeposit ? '/portal/riders' : isOrderAlert ? '/portal/trips' : '/portal/dashboard');
                        return (
                          <div
                            key={n.id}
                            className="admin-notif-item"
                            style={{
                              cursor: 'pointer',
                              borderLeft: isDeposit
                                ? '3px solid #D97706'
                                : isDelivered
                                ? '3px solid #059669'
                                : '3px solid var(--color-primary)',
                              backgroundColor: isDeposit ? '#FFFBEB' : isDelivered ? '#ECFDF5' : undefined
                            }}
                            onClick={() => {
                              setNotifDropdownOpen(false);
                              navigate(targetUrl);
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                              <div className="notif-item-title">{n.title}</div>
                              <span style={{ fontSize: '0.68rem', color: '#64748B', whiteSpace: 'nowrap' }}>
                                {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                            <div className="notif-item-body">{n.body}</div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="admin-profile-pill" onClick={() => setMobileMoreOpen(!mobileMoreOpen)} role="button" tabIndex={0} title="Account Details">
              <span className="admin-profile-avatar">
                {adminUser.email.charAt(0).toUpperCase()}
              </span>
              <span className="admin-profile-name">{adminUser.email}</span>
            </div>
          </div>
        </header>

        <main className="admin-content-body">{children}</main>

        {/* Mobile Human-Centric Bottom Navigation Bar */}
        <nav className="admin-mobile-bottom-nav" aria-label="Mobile Bottom Navigation">
          {mobilePrimaryTabs.map((item) => {
            const active = isNavActive(item.path, item.alias);
            return (
              <Link
                key={item.path}
                href={item.path}
                className={`admin-bottom-nav-item ${active ? 'active' : ''}`}
                onClick={() => {
                  setMobileMoreOpen(false);
                  setMobileMenuOpen(false);
                }}
              >
                <span className="admin-bottom-nav-icon">
                  <i className={item.icon} />
                </span>
                <span className="admin-bottom-nav-label">{item.label}</span>
              </Link>
            );
          })}

          {/* "More" Trigger Button */}
          <button
            type="button"
            className={`admin-bottom-nav-item ${isMoreActive || mobileMoreOpen ? 'active' : ''}`}
            onClick={() => setMobileMoreOpen(!mobileMoreOpen)}
            aria-label="More admin sections"
          >
            <span className="admin-bottom-nav-icon">
              <i className="fa-solid fa-bars" />
            </span>
            <span className="admin-bottom-nav-label">More</span>
            {isMoreActive && <span className="admin-bottom-more-dot" />}
          </button>
        </nav>

        {/* Mobile "More" Drawer / Action Sheet */}
        <div className={`admin-mobile-more-sheet ${mobileMoreOpen ? 'open' : ''}`}>
          <div className="admin-more-sheet-handle" onClick={() => setMobileMoreOpen(false)} />
          <div className="admin-more-sheet-header">
            <div>
              <div className="admin-more-sheet-title">Admin Workspaces</div>
              <div className="admin-more-sheet-subtitle">All sections of the Meyourm console</div>
            </div>
            <button
              type="button"
              className="admin-sheet-close-btn"
              onClick={() => setMobileMoreOpen(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
          </div>

          <div className="admin-more-sheet-grid">
            {mobileSecondaryTabs.map((item) => {
              const active = isNavActive(item.path);
              return (
                <Link
                  key={item.path}
                  href={item.path}
                  className={`admin-more-grid-card ${active ? 'active' : ''}`}
                  onClick={() => setMobileMoreOpen(false)}
                >
                  <div className="admin-more-card-icon">
                    <i className={item.icon} />
                  </div>
                  <div className="admin-more-card-info">
                    <div className="admin-more-card-label">{item.label}</div>
                    <div className="admin-more-card-desc">{item.desc}</div>
                  </div>
                </Link>
              );
            })}
          </div>

          {/* User profile & Sign out inside More sheet */}
          <div className="admin-more-sheet-footer">
            <div className="admin-more-user-card">
              <span className="admin-profile-avatar large">
                {adminUser.email.charAt(0).toUpperCase()}
              </span>
              <div className="admin-more-user-meta">
                <div className="admin-more-user-email">{adminUser.email}</div>
                <div className="admin-more-user-role">
                  Admin
                </div>
              </div>
            </div>

            <button
              type="button"
              className="admin-more-logout-btn"
              onClick={handleLogout}
              disabled={isLoggingOut}
            >
              <i className="fa-solid fa-arrow-right-from-bracket" />
              <span>{isLoggingOut ? 'Signing out...' : 'Sign Out of Admin'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
