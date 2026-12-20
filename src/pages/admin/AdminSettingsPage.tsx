import React, { useState } from 'react';
import { pushNotificationService, playNotificationChime } from '../../services';
import type { AdminUser } from '../../types';
import './AdminPages.css';

interface AdminSettingsPageProps {
  adminUser: AdminUser;
}

export const AdminSettingsPage: React.FC<AdminSettingsPageProps> = ({ adminUser }) => {
  const [pushStatus, setPushStatus] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleEnableAlerts = async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await pushNotificationService.registerAdminNotifications();
      if (res.success) {
        setPushStatus('granted');
        setFeedback({ ok: true, text: 'Alerts are on for this device.' });
      } else {
        setFeedback({ ok: false, text: 'Could not turn on alerts. Check your browser permissions.' });
      }
    } finally {
      setLoading(false);
    }
  };

  const alertsOn = pushStatus === 'granted';
  const alertsBlocked = pushStatus === 'denied';

  return (
    <div style={{ maxWidth: 720, margin: '0 auto' }}>
      {/* Account */}
      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Your Account</h2>
        </div>
        <div className="admin-card-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 18 }}>
            <div>
              <div className="admin-metric-label">Email</div>
              <div style={{ fontSize: '1rem', fontWeight: 700, marginTop: 4, wordBreak: 'break-all' }}>
                {adminUser.email}
              </div>
            </div>
            <div>
              <div className="admin-metric-label">Role</div>
              <div style={{ marginTop: 4 }}>
                <span className="status-badge accepted">Admin</span>
              </div>
            </div>
            <div>
              <div className="admin-metric-label">Member Since</div>
              <div style={{ fontSize: '0.95rem', fontWeight: 600, marginTop: 4 }}>
                {new Date(adminUser.createdAt).toLocaleDateString()}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Alerts */}
      <div className="admin-card">
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">Alerts</h2>
            <div className="admin-metric-subtext" style={{ marginTop: 2 }}>
              Get notified about new orders and deposits.
            </div>
          </div>
          <span className={`status-badge ${alertsOn ? 'completed' : alertsBlocked ? 'cancelled' : 'pending'}`}>
            {alertsOn ? 'On' : alertsBlocked ? 'Blocked' : 'Off'}
          </span>
        </div>
        <div className="admin-card-body">
          {feedback && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                marginBottom: 14,
                fontSize: '0.88rem',
                fontWeight: 600,
                background: feedback.ok ? '#ECFDF5' : '#FEF2F2',
                color: feedback.ok ? '#065F46' : '#991B1B'
              }}
            >
              {feedback.text}
            </div>
          )}

          {alertsBlocked && (
            <p className="admin-metric-subtext" style={{ marginTop: 0, marginBottom: 14 }}>
              Alerts are blocked in your browser. Allow notifications for this site in your browser settings.
            </p>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="admin-action-btn success"
              disabled={loading}
              onClick={handleEnableAlerts}
            >
              {loading ? 'Please wait...' : alertsOn ? 'Refresh Alerts' : 'Turn On Alerts'}
            </button>
            <button
              type="button"
              className="admin-action-btn neutral"
              onClick={() => playNotificationChime('order')}
            >
              Test Sound
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
