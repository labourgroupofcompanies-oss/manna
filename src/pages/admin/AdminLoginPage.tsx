import React, { useState, useEffect } from 'react';
import { useRouter } from '../../router';
import { adminService } from '../../services';
import { supabase } from '../../services/supabase';
import { Button } from '../../components/common/Button';
import { getPublicSiteUrl, isAdminSubdomain } from '../../utils/adminHost';
import './AdminLoginPage.css';

type AdminAuthView = 'login' | 'forgot' | 'recovery';

function isRecoveryUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const search = window.location.search.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  return search.includes('mode=recovery') || hash.includes('type=recovery');
}

export const AdminLoginPage: React.FC = () => {
  const { navigate } = useRouter();
  const [viewMode, setViewMode] = useState<AdminAuthView>(() => (isRecoveryUrl() ? 'recovery' : 'login'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Forgot / Recovery state
  const [forgotSent, setForgotSent] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [recoveryDone, setRecoveryDone] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [checkingExistingSession, setCheckingExistingSession] = useState(() => !isRecoveryUrl());

  // Listen for Supabase PASSWORD_RECOVERY event when admin opens emailed reset link
  useEffect(() => {
    if (!supabase) return;
    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setViewMode('recovery');
        setCheckingExistingSession(false);
        setErrorMessage(null);
      }
    });
    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  // Check if already authenticated as admin (skip redirect while in recovery mode)
  useEffect(() => {
    if (isRecoveryUrl()) {
      setCheckingExistingSession(false);
      return;
    }
    let isMounted = true;
    async function checkSession() {
      try {
        const { isAdmin } = await adminService.checkIsAdmin();
        if (isMounted && isAdmin) {
          navigate('/portal/dashboard', { replace: true });
        }
      } finally {
        if (isMounted) {
          setCheckingExistingSession(false);
        }
      }
    }
    checkSession();
    return () => {
      isMounted = false;
    };
  }, [navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMessage('Wrong login details');
      return;
    }

    setLoading(true);
    try {
      const result = await adminService.loginAdmin(cleanEmail, password);
      if (result.success) {
        navigate('/portal/dashboard', { replace: true });
      } else {
        setErrorMessage('Wrong login details');
      }
    } catch {
      setErrorMessage('Wrong login details');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMessage('Enter your administrator email address.');
      return;
    }

    setLoading(true);
    try {
      await adminService.requestAdminPasswordReset(cleanEmail);
      setForgotSent(true);
    } finally {
      setLoading(false);
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (newPassword.length < 6) {
      setErrorMessage('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await adminService.completeAdminPasswordReset(newPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Could not update password. Your reset link may have expired.');
        return;
      }
      setRecoveryDone(true);
      setNewPassword('');
      setConfirmNewPassword('');
    } finally {
      setLoading(false);
    }
  };

  if (checkingExistingSession) {
    return (
      <div className="admin-login-shell">
        <div className="admin-login-checking">
          <div className="admin-spinner" />
          <p>Verifying admin session...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-login-shell">
      <div className="admin-login-card">
        <div className="admin-login-brand">
          <img src="/meyourm-logo.png" alt="Meyourm — Fast. Easy. Reliable" className="admin-login-logo" />
          <div className="admin-login-badge">
            <i className="fa-solid fa-shield-halved" />
            <span>Administrator Access</span>
          </div>
          <h1 className="admin-login-title">
            {viewMode === 'forgot'
              ? 'Reset Admin Password'
              : viewMode === 'recovery'
              ? 'Set New Admin Password'
              : 'Meyourm Operations'}
          </h1>
          <p className="admin-login-subtitle">
            {viewMode === 'forgot'
              ? 'We will email a password reset link if your address is registered.'
              : viewMode === 'recovery'
              ? 'Choose a strong new password for your administrator account.'
              : 'Fleet, verifications, and real-time dispatch control'}
          </p>
        </div>

        {errorMessage && (
          <div className="admin-login-error" role="alert">
            <span className="admin-login-error-icon">
              <i className="fa-solid fa-triangle-exclamation" />
            </span>
            <div className="admin-login-error-text">
              <strong>{errorMessage}</strong>
            </div>
          </div>
        )}

        {/* VIEW 1: FORGOT PASSWORD */}
        {viewMode === 'forgot' && (
          forgotSent ? (
            <div className="admin-login-form">
              <div className="admin-login-info" role="status">
                If <strong>{email.trim()}</strong> is linked to an administrator account, a password reset
                link has been sent to your inbox. Check your spam folder if you don't see it.
              </div>
              <Button
                type="button"
                variant="primary"
                fullWidth
                onClick={() => {
                  setViewMode('login');
                  setForgotSent(false);
                  setErrorMessage(null);
                }}
                style={{ minHeight: '46px', fontWeight: 600 }}
              >
                Back to Admin Sign In
              </Button>
            </div>
          ) : (
            <form onSubmit={handleForgotSubmit} className="admin-login-form" noValidate>
              <div className="admin-form-group">
                <label className="admin-form-label" htmlFor="admin-forgot-email">
                  Admin Email Address
                </label>
                <div className="admin-input-wrapper">
                  <span className="admin-input-icon">
                    <i className="fa-solid fa-envelope" />
                  </span>
                  <input
                    id="admin-forgot-email"
                    type="email"
                    inputMode="email"
                    className="admin-form-input with-icon"
                    placeholder="you@example.com"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    disabled={loading}
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={loading}
                style={{ marginTop: '4px', minHeight: '48px', fontSize: '1rem', fontWeight: 600 }}
              >
                {loading ? 'Sending Reset Link...' : 'Send Password Reset Link'}
              </Button>

              <button
                type="button"
                className="admin-forgot-link"
                style={{ alignSelf: 'center' }}
                onClick={() => {
                  setViewMode('login');
                  setErrorMessage(null);
                }}
              >
                &larr; Back to Sign In
              </button>
            </form>
          )
        )}

        {/* VIEW 2: PASSWORD RECOVERY LANDING (FROM EMAIL LINK) */}
        {viewMode === 'recovery' && (
          recoveryDone ? (
            <div className="admin-login-form">
              <div className="admin-login-info" role="status">
                Your administrator password has been updated.
              </div>
              <Button
                type="button"
                variant="primary"
                fullWidth
                onClick={() => navigate('/portal/dashboard', { replace: true })}
                style={{ minHeight: '46px', fontWeight: 600 }}
              >
                Continue to Admin Console &rarr;
              </Button>
            </div>
          ) : (
            <form onSubmit={handleRecoverySubmit} className="admin-login-form" noValidate>
              <div className="admin-form-group">
                <label className="admin-form-label" htmlFor="admin-new-password">
                  New Password (min 6 characters)
                </label>
                <div className="admin-input-wrapper">
                  <span className="admin-input-icon">
                    <i className="fa-solid fa-key" />
                  </span>
                  <input
                    id="admin-new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    className="admin-form-input with-icon with-action"
                    placeholder="Create a new password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    disabled={loading}
                    required
                  />
                  <button
                    type="button"
                    className="admin-password-toggle"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    tabIndex={-1}
                  >
                    <i className={`fa-solid ${showNewPassword ? 'fa-eye-slash' : 'fa-eye'}`} />
                  </button>
                </div>
              </div>

              <div className="admin-form-group">
                <label className="admin-form-label" htmlFor="admin-confirm-password">
                  Confirm New Password
                </label>
                <div className="admin-input-wrapper">
                  <span className="admin-input-icon">
                    <i className="fa-solid fa-key" />
                  </span>
                  <input
                    id="admin-confirm-password"
                    type={showNewPassword ? 'text' : 'password'}
                    className="admin-form-input with-icon"
                    placeholder="Type new password again"
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => {
                      setConfirmNewPassword(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    disabled={loading}
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={loading}
                style={{ marginTop: '4px', minHeight: '48px', fontSize: '1rem', fontWeight: 600 }}
              >
                {loading ? 'Updating Password...' : 'Save New Password'}
              </Button>
            </form>
          )
        )}

        {/* VIEW 3: STANDARD ADMIN SIGN IN */}
        {viewMode === 'login' && (
          <form onSubmit={handleSubmit} className="admin-login-form" noValidate>
            <div className="admin-form-group">
              <label className="admin-form-label" htmlFor="admin-email">
                Admin Email Address
              </label>
              <div className="admin-input-wrapper">
                <span className="admin-input-icon">
                  <i className="fa-solid fa-envelope" />
                </span>
                <input
                  id="admin-email"
                  type="email"
                  inputMode="email"
                  className="admin-form-input with-icon"
                  placeholder="you@example.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  disabled={loading}
                  required
                />
              </div>
            </div>

            <div className="admin-form-group">
              <label className="admin-form-label" htmlFor="admin-password">
                Admin Password
              </label>
              <div className="admin-input-wrapper">
                <span className="admin-input-icon">
                  <i className="fa-solid fa-key" />
                </span>
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  className="admin-form-input with-icon with-action"
                  placeholder="Enter password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  disabled={loading}
                  required
                />
                <button
                  type="button"
                  className="admin-password-toggle"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  <i className={`fa-solid ${showPassword ? 'fa-eye-slash' : 'fa-eye'}`} />
                </button>
              </div>
              <button
                type="button"
                className="admin-forgot-link"
                onClick={() => {
                  setViewMode('forgot');
                  setForgotSent(false);
                  setErrorMessage(null);
                }}
              >
                Forgot password?
              </button>
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={loading}
              style={{ marginTop: '8px', minHeight: '48px', fontSize: '1rem', fontWeight: 600 }}
            >
              {loading ? 'Signing in...' : 'Sign In to Admin Console →'}
            </Button>
          </form>
        )}

        <div className="admin-login-footer">
          <div className="admin-login-security-pill">
            <i className="fa-solid fa-lock" />
            <span>Protected Admin Access</span>
          </div>

          <div className="admin-login-links">
            <a
              href={getPublicSiteUrl('/')}
              className="admin-back-link"
              onClick={(e) => {
                if (isAdminSubdomain()) return;
                e.preventDefault();
                navigate('/');
              }}
            >
              ← Customer Booking View
            </a>
            <span className="admin-link-sep">•</span>
            <a
              href={getPublicSiteUrl('/rider')}
              className="admin-back-link"
              onClick={(e) => {
                if (isAdminSubdomain()) return;
                e.preventDefault();
                navigate('/rider');
              }}
            >
              Rider Portal →
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
