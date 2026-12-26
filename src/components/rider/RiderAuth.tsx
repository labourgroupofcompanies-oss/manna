import React, { useState } from 'react';
import { riderService, pushNotificationService } from '../../services';
import { validateGhanaPhone, STATIONS_BY_ZONE, getSupportPhone, getSupportTelLink, getSupportWhatsAppLink } from '../../utils';
import type { RiderProfile, RiderRegistrationPayload, RiderLoginPayload } from '../../types';
import { LivePhotoGuide } from './LivePhotoGuide';
import './RiderAuth.css';

interface RiderAuthProps {
  onAuthSuccess: (rider: RiderProfile) => void;
}

export const RiderAuth: React.FC<RiderAuthProps> = ({ onAuthSuccess }) => {
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot' | 'set-password'>('login');

  // Forgot password state
  const [forgotPhone, setForgotPhone] = useState('');
  const [forgotSubmitted, setForgotSubmitted] = useState(false);

  // Forced new-password state (after signing in with an admin-issued temporary password)
  const [pendingRider, setPendingRider] = useState<RiderProfile | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // Login form state
  const [loginPhone, setLoginPhone] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Register form state
  const [regFullName, setRegFullName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regBikePlate, setRegBikePlate] = useState('');
  const [regBikeModel, setRegBikeModel] = useState('');
  const [regBikeColour, setRegBikeColour] = useState('');
  const [regOperatingArea, setRegOperatingArea] = useState('Main Lorry Station');
  const [regReferredBy, setRegReferredBy] = useState('');
  const [profilePhoto, setProfilePhoto] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [showLivePhotoGuide, setShowLivePhotoGuide] = useState(false);

  // Status & Feedback
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [regSuccess, setRegSuccess] = useState(false);

  // Phone validation
  const loginValidation = validateGhanaPhone(loginPhone);
  const regValidation = validateGhanaPhone(regPhone);

  // 1. Handle Login
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!loginValidation.isValid || !loginPassword) {
      setErrorMessage('Wrong login details');
      return;
    }

    setLoading(true);
    try {
      const payload: RiderLoginPayload = {
        phoneNumber: loginValidation.formatted || loginPhone.trim(),
        password: loginPassword
      };

      const result = await riderService.loginRider(payload);

      if (!result.success || !result.rider) {
        setErrorMessage('Wrong login details');
        return;
      }

      if (result.mustChangePassword) {
        setPendingRider(result.rider);
        setLoginPassword('');
        setAuthMode('set-password');
        return;
      }

      pushNotificationService.registerRiderNotifications(result.rider.id).catch(() => {});
      onAuthSuccess(result.rider);
    } catch {
      setErrorMessage('Wrong login details');
    } finally {
      setLoading(false);
    }
  };

  // 1b. Handle "Forgot password?" request
  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!validateGhanaPhone(forgotPhone).isValid) {
      setErrorMessage('Enter the phone number you registered with.');
      return;
    }

    setLoading(true);
    try {
      await riderService.requestPasswordReset(forgotPhone);
      setForgotSubmitted(true);
    } finally {
      setLoading(false);
    }
  };

  // 1c. Handle forced new password after temporary-password sign in
  const handleSetNewPassword = async (e: React.FormEvent) => {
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
    if (!pendingRider) {
      setAuthMode('login');
      return;
    }

    setLoading(true);
    try {
      const res = await riderService.setNewPassword(newPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Could not update password. Please try again.');
        return;
      }
      const rider = pendingRider;
      setPendingRider(null);
      setNewPassword('');
      setConfirmNewPassword('');
      pushNotificationService.registerRiderNotifications(rider.id).catch(() => {});
      onAuthSuccess(rider);
    } finally {
      setLoading(false);
    }
  };

  const handleCancelSetPassword = async () => {
    await riderService.logoutRider().catch(() => {});
    setPendingRider(null);
    setNewPassword('');
    setConfirmNewPassword('');
    setErrorMessage(null);
    setAuthMode('login');
  };

  const goToLogin = () => {
    setAuthMode('login');
    setErrorMessage(null);
    setForgotSubmitted(false);
  };

  // 2. Handle Registration
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!regFullName.trim()) {
      setErrorMessage('Please enter your full name.');
      return;
    }

    if (!regValidation.isValid) {
      setErrorMessage(regValidation.error || 'Please enter a valid Ghanaian phone number.');
      return;
    }

    if (regPassword.length < 6) {
      setErrorMessage('Password must be at least 6 characters.');
      return;
    }

    if (!regBikePlate.trim()) {
      setErrorMessage('Please enter your motorcycle number plate.');
      return;
    }

    if (!regBikeModel.trim()) {
      setErrorMessage('Please enter your motorcycle model (e.g. Boxer 150).');
      return;
    }

    if (!profilePhoto) {
      setErrorMessage('Profile photo is required. Please capture a clear live photo of your face.');
      return;
    }

    setLoading(true);
    try {
      const payload: RiderRegistrationPayload = {
        fullName: regFullName.trim(),
        phoneNumber: regValidation.formatted || regPhone.trim(),
        password: regPassword,
        motorcycleRegistration: regBikePlate.trim().toUpperCase(),
        motorcycleModel: regBikeModel.trim(),
        motorcycleColour: regBikeColour.trim() || 'Black',
        operatingArea: regOperatingArea.trim(),
        referredBy: regReferredBy.trim() || undefined,
        profilePhotoFile: profilePhoto || undefined
      };

      const result = await riderService.registerRider(payload);

      if (!result.success || !result.rider) {
        setErrorMessage(result.error || 'Could not complete registration.');
        return;
      }

      pushNotificationService.notifyRiderRegistered({
        fullName: result.rider.fullName,
        phoneNumber: result.rider.phoneNumber,
        operatingArea: result.rider.operatingArea
      }).catch(() => {});

      setRegSuccess(true);
    } finally {
      setLoading(false);
    }
  };

  if (regSuccess) {
    return (
      <div className="rider-auth-box">
        <div className="reg-success-view">
          <div className="success-check-circle" aria-hidden="true">
            <i className="fa-solid fa-check" style={{ fontSize: '1.5rem' }} />
          </div>
          <h2 className="auth-title">Account Created</h2>
          <p className="auth-subtitle">
            Your rider account is ready. Sign in to start taking orders.
          </p>
          <button
            type="button"
            className="btn-auth-primary"
            onClick={() => {
              setRegSuccess(false);
              setAuthMode('login');
              setLoginPhone(regPhone);
            }}
          >
            Sign In Now
          </button>
        </div>
      </div>
    );
  }

  if (authMode === 'forgot') {
    return (
      <div className="rider-auth-box">
        <div className="auth-header">
          <h2 className="auth-title">Forgot Password</h2>
          <p className="auth-subtitle">
            {forgotSubmitted
              ? 'Request received.'
              : 'Enter the phone number you registered with.'}
          </p>
        </div>

        {forgotSubmitted ? (
          <div className="auth-form-fields">
            <div className="auth-info-box" role="status">
              If this number is registered, our support team will call you on it shortly to confirm it's you
              and give you a temporary password. You'll choose a new password when you sign in.
            </div>
            <button type="button" className="btn-auth-primary" onClick={goToLogin}>
              Back to Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleForgotSubmit} className="auth-form-fields" noValidate>
            {errorMessage && (
              <div className="auth-error-box" role="alert">
                {errorMessage}
              </div>
            )}

            <div className="auth-field">
              <label htmlFor="forgot-phone-input" className="field-label">
                <span>Registered Phone Number</span>
              </label>
              <div className="phone-input-row">
                <span className="country-code-pill">+233</span>
                <input
                  id="forgot-phone-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="024 123 4567"
                  value={forgotPhone}
                  onChange={(e) => {
                    setForgotPhone(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  className="input-simple"
                  required
                />
              </div>
            </div>

            <button type="submit" disabled={loading} className="btn-auth-primary">
              {loading ? 'Sending...' : 'Request Password Reset'}
            </button>

            <p className="auth-switch-text">
              Remembered it?{' '}
              <button type="button" className="auth-switch-link" onClick={goToLogin}>
                Back to Sign In
              </button>
            </p>
          </form>
        )}
      </div>
    );
  }

  if (authMode === 'set-password') {
    return (
      <div className="rider-auth-box">
        <div className="auth-header">
          <h2 className="auth-title">Set a New Password</h2>
          <p className="auth-subtitle">
            You signed in with a temporary password. Choose your own password to continue.
          </p>
        </div>

        <form onSubmit={handleSetNewPassword} className="auth-form-fields" noValidate>
          {errorMessage && (
            <div className="auth-error-box" role="alert">
              {errorMessage}
            </div>
          )}

          <div className="auth-field">
            <label htmlFor="new-pwd-input" className="field-label">
              New Password (min 6 characters)
            </label>
            <div className="password-input-row">
              <input
                id="new-pwd-input"
                type={showNewPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Create a new password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                className="input-simple"
                required
              />
              <button
                type="button"
                className="eye-btn"
                onClick={() => setShowNewPassword(!showNewPassword)}
                aria-label={showNewPassword ? 'Hide password' : 'Show password'}
              >
                <i className={`fa-solid ${showNewPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="confirm-pwd-input" className="field-label">
              Confirm New Password
            </label>
            <input
              id="confirm-pwd-input"
              type={showNewPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Type it again"
              value={confirmNewPassword}
              onChange={(e) => {
                setConfirmNewPassword(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              className="input-simple"
              required
            />
          </div>

          <button type="submit" disabled={loading} className="btn-auth-primary">
            {loading ? 'Saving...' : 'Save Password & Continue'}
          </button>

          <p className="auth-switch-text">
            <button type="button" className="auth-switch-link" onClick={handleCancelSetPassword}>
              Cancel and sign out
            </button>
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className="rider-auth-box">
      {/* Simple Header */}
      <div className="auth-header">
        <h2 className="auth-title">{authMode === 'login' ? 'Rider Sign In' : 'New Rider Sign Up'}</h2>
        <p className="auth-subtitle">
          {authMode === 'login'
            ? 'Sign in to start taking orders.'
            : 'Register to start delivering.'}
        </p>
      </div>

      {/* Pill Switcher */}
      <div className="auth-pill-switcher" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={authMode === 'login'}
          className={`pill-switch-btn ${authMode === 'login' ? 'active' : ''}`}
          onClick={() => {
            setAuthMode('login');
            setErrorMessage(null);
          }}
        >
          Sign In
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={authMode === 'register'}
          className={`pill-switch-btn ${authMode === 'register' ? 'active' : ''}`}
          onClick={() => {
            setAuthMode('register');
            setErrorMessage(null);
          }}
        >
          Register
        </button>
      </div>

      {/* Error Alert */}
      {errorMessage && (
        <div className="auth-error-box" role="alert">
          {errorMessage}
        </div>
      )}

      {/* LOGIN FORM */}
      {authMode === 'login' && (
        <form onSubmit={handleLogin} className="auth-form-fields" noValidate>
          <div className="auth-field">
            <label htmlFor="login-phone-input" className="field-label">
              <span>Phone Number</span>
              {loginPhone && loginValidation.carrier && (
                <span className="carrier-tag">{loginValidation.carrier}</span>
              )}
            </label>
            <div className="phone-input-row">
              <span className="country-code-pill">+233</span>
              <input
                id="login-phone-input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="024 123 4567"
                value={loginPhone}
                onChange={(e) => {
                  setLoginPhone(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                className="input-simple"
                required
              />
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="login-pwd-input" className="field-label">
              <span>Password</span>
            </label>
            <div className="password-input-row">
              <input
                id="login-pwd-input"
                type={showLoginPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Enter password"
                value={loginPassword}
                onChange={(e) => {
                  setLoginPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                className="input-simple"
                required
              />
              <button
                type="button"
                className="eye-btn"
                onClick={() => setShowLoginPassword(!showLoginPassword)}
                aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
              >
                <i className={`fa-solid ${showLoginPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              className="auth-forgot-link"
              onClick={() => {
                setAuthMode('forgot');
                setErrorMessage(null);
                setForgotSubmitted(false);
                setForgotPhone(loginPhone);
              }}
            >
              Forgot password?
            </button>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn-auth-primary"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>

          <p className="auth-switch-text">
            Don't have an account?{' '}
            <button
              type="button"
              className="auth-switch-link"
              onClick={() => {
                setAuthMode('register');
                setErrorMessage(null);
              }}
            >
              Register here
            </button>
          </p>
        </form>
      )}

      {/* REGISTRATION FORM */}
      {authMode === 'register' && (
        <form onSubmit={handleRegister} className="auth-form-fields" noValidate>
          <div className="auth-field">
            <label htmlFor="reg-name-input" className="field-label">
              Full Name
            </label>
            <input
              id="reg-name-input"
              type="text"
              autoComplete="name"
              placeholder="e.g. Kwame Mensah"
              value={regFullName}
              onChange={(e) => setRegFullName(e.target.value)}
              className="input-simple"
              required
            />
          </div>

          <div className="auth-field">
            <label htmlFor="reg-phone-input" className="field-label">
              <span>Phone Number</span>
              {regPhone && regValidation.carrier && (
                <span className="carrier-tag">{regValidation.carrier}</span>
              )}
            </label>
            <div className="phone-input-row">
              <span className="country-code-pill">+233</span>
              <input
                id="reg-phone-input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="024 123 4567"
                value={regPhone}
                onChange={(e) => {
                  setRegPhone(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                className="input-simple"
                required
              />
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="reg-pwd-input" className="field-label">
              Password (min 6 characters)
            </label>
            <div className="password-input-row">
              <input
                id="reg-pwd-input"
                type={showRegPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Create a password"
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                className="input-simple"
                required
              />
              <button
                type="button"
                className="eye-btn"
                onClick={() => setShowRegPassword(!showRegPassword)}
                aria-label={showRegPassword ? 'Hide password' : 'Show password'}
              >
                <i className={`fa-solid ${showRegPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="reg-plate-input" className="field-label">
              Number Plate
            </label>
            <input
              id="reg-plate-input"
              type="text"
              placeholder="e.g. M-24-GR-1042"
              value={regBikePlate}
              onChange={(e) => setRegBikePlate(e.target.value.toUpperCase())}
              className="input-simple"
              style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}
              required
            />
          </div>

          <div className="form-cols-2">
            <div className="auth-field">
              <label htmlFor="reg-model-input" className="field-label">
                Motorcycle Model
              </label>
              <input
                id="reg-model-input"
                type="text"
                placeholder="e.g. Boxer 150"
                value={regBikeModel}
                onChange={(e) => setRegBikeModel(e.target.value)}
                className="input-simple"
                required
              />
            </div>

            <div className="auth-field">
              <label htmlFor="reg-colour-input" className="field-label">
                Colour
              </label>
              <input
                id="reg-colour-input"
                type="text"
                placeholder="e.g. Black"
                value={regBikeColour}
                onChange={(e) => setRegBikeColour(e.target.value)}
                className="input-simple"
              />
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="reg-area-select" className="field-label">
              Moto Station
            </label>
            <select
              id="reg-area-select"
              value={regOperatingArea}
              onChange={(e) => setRegOperatingArea(e.target.value)}
              className="input-simple"
              style={{ cursor: 'pointer' }}
            >
              <optgroup label="Kadjebi Town">
                {STATIONS_BY_ZONE['Kadjebi Town'].map((st) => (
                  <option key={st.slug} value={st.name}>
                    {st.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Outside Kadjebi Town">
                {STATIONS_BY_ZONE['Outside Kadjebi Town'].map((st) => (
                  <option key={st.slug} value={st.name}>
                    {st.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <div className="auth-field">
            <label htmlFor="reg-referrer-input" className="field-label">
              <span>Referred By</span>
              <span style={{ fontSize: '0.72rem', fontWeight: 500, color: '#64748B' }}>Optional</span>
            </label>
            <input
              id="reg-referrer-input"
              type="text"
              placeholder="Name of person who referred you"
              value={regReferredBy}
              onChange={(e) => setRegReferredBy(e.target.value)}
              className="input-simple"
              maxLength={120}
            />
          </div>

          <div className="auth-field">
            <label className="field-label">
              <span>
                Profile Photo <span className="required-star">*</span>
              </span>
              <span className="required-badge">Required</span>
            </label>

            {photoPreviewUrl ? (
              <div className="photo-confirmed-card">
                <div className="photo-confirmed-avatar-wrap">
                  <img src={photoPreviewUrl} alt="Rider Profile" className="photo-confirmed-avatar" />
                  <div className="photo-confirmed-check" title="Live Photo Verified">
                    <i className="fa-solid fa-check" aria-hidden="true" style={{ fontSize: '0.75rem' }} />
                  </div>
                </div>
                <div className="photo-confirmed-details">
                  <p className="photo-confirmed-title">Live Photo Captured</p>
                  <p className="photo-confirmed-sub">Clear headshot ready for passenger verification</p>
                  <button
                    type="button"
                    className="btn-retake-compact"
                    onClick={() => setShowLivePhotoGuide(true)}
                  >
                    Retake Live Photo
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="live-photo-trigger-card"
                onClick={() => setShowLivePhotoGuide(true)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    setShowLivePhotoGuide(true);
                  }
                }}
              >
                <div className="camera-icon-badge" aria-hidden="true">
                  <i className="fa-solid fa-camera" style={{ fontSize: '1.2rem' }} />
                </div>
                <div>
                  <p className="live-photo-trigger-title">Take Live Guided Photo</p>
                  <p className="live-photo-trigger-hint">
                    Your photo is only shown to passengers after you accept their ride so they can recognize you safely.
                  </p>
                </div>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn-auth-primary"
          >
            {loading ? 'Creating Account...' : 'Complete Registration'}
          </button>

          <p className="auth-switch-text">
            Already have an account?{' '}
            <button
              type="button"
              className="auth-switch-link"
              onClick={() => {
                setAuthMode('login');
                setErrorMessage(null);
              }}
            >
              Sign in
            </button>
          </p>

          <div
            style={{
              marginTop: '12px',
              paddingTop: '12px',
              borderTop: '1px solid #E2E8F0',
              textAlign: 'center',
              fontSize: '0.78rem',
              color: '#64748B'
            }}
          >
            <div>Meyourm Rider Support &bull; Kadjebi</div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', marginTop: '4px', fontWeight: 600 }}>
              <a href={getSupportTelLink()} style={{ color: '#063A9B', textDecoration: 'none' }}>
                <i className="fa-solid fa-phone" aria-hidden="true" style={{ marginRight: '4px' }} />
                {getSupportPhone()}
              </a>
              <a
                href={getSupportWhatsAppLink('Hello Meyourm Support, I have a question about registering as a rider.')}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#15803D', textDecoration: 'none' }}
              >
                <i className="fa-brands fa-whatsapp" aria-hidden="true" style={{ marginRight: '4px' }} />
                WhatsApp Support
              </a>
            </div>
          </div>
        </form>
      )}

      {showLivePhotoGuide && (
        <LivePhotoGuide
          onPhotoCaptured={(file) => {
            setProfilePhoto(file);
            setPhotoPreviewUrl(URL.createObjectURL(file));
          }}
          onClose={() => setShowLivePhotoGuide(false)}
        />
      )}
    </div>
  );
};
