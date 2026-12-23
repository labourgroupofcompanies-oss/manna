import React, { useEffect, useState } from 'react';
import { useRouter } from '../../router';
import { isAdminContext } from '../../utils/adminHost';
import './PwaInstallBanner.css';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DISMISS_STORAGE_KEY = 'meyourm_pwa_install_dismissed_at';
const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true
  );
}

function isIosSafari(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isWebKit = /WebKit/.test(ua);
  const isOtherIosBrowser = /CriOS|FxiOS|OPiOS|EdgiOS/.test(ua);
  return isIos && isWebKit && !isOtherIosBrowser;
}

function wasRecentlyDismissed(): boolean {
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export const PwaInstallBanner: React.FC = () => {
  const { currentPath } = useRouter();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => wasRecentlyDismissed());

  useEffect(() => {
    if (isStandaloneMode() || dismissed) return;

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setShowIosGuide(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    if (isIosSafari()) {
      setShowIosGuide(true);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [dismissed]);

  if (dismissed || isStandaloneMode() || (!deferredPrompt && !showIosGuide)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    setDeferredPrompt(null);
    setShowIosGuide(false);
    try {
      window.localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore storage errors
    }
  };

  const handleInstallClick = async () => {
    if (!deferredPrompt || installing) return;
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    } finally {
      setInstalling(false);
    }
  };

  const isAdminPortal = isAdminContext(currentPath);

  return (
    <div
      className={`pwa-install-banner ${isAdminPortal ? 'above-admin-nav' : ''}`}
      role="region"
      aria-label={isAdminPortal ? 'Install Meyourm Admin App' : 'Install Meyourm App'}
    >
      <img
        src="/icons/icon-192x192.png"
        alt={isAdminPortal ? 'Meyourm Admin' : 'Meyourm'}
        className="pwa-install-icon"
        width={42}
        height={42}
      />

      <div className="pwa-install-copy">
        <div className="pwa-install-title">
          {isAdminPortal ? 'Install Meyourm Admin app' : 'Install Meyourm on your phone'}
        </div>
        {deferredPrompt ? (
          <div className="pwa-install-sub">
            {isAdminPortal
              ? 'Save the Admin Portal directly to your home screen.'
              : 'Add to your home screen for fast, full-screen access.'}
          </div>
        ) : (
          <div className="pwa-install-sub">
            Tap <i className="fa-solid fa-arrow-up-from-bracket" aria-hidden="true" /> <strong>Share</strong>, then{' '}
            <strong>Add to Home Screen</strong>.
          </div>
        )}
      </div>

      <div className="pwa-install-actions">
        {deferredPrompt && (
          <button
            type="button"
            className="pwa-install-btn"
            onClick={handleInstallClick}
            disabled={installing}
          >
            {installing ? 'Opening...' : 'Install'}
          </button>
        )}
        <button
          type="button"
          className="pwa-install-close"
          onClick={handleDismiss}
          aria-label="Dismiss install banner"
        >
          <i className="fa-solid fa-xmark" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
