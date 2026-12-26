import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { adminService, pushNotificationService } from '../../services';
import { supabase, isSupabaseConfigured } from '../../services/supabase';
import type {
  RiderWithStats,
  RiderVerificationStatus,
  RiderVerificationDocument,
  Order,
  AdminForwardedMomoReceipt,
  OrderRatingRecord
} from '../../types';
import './AdminPages.css';

const TEMP_PASSWORD_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateTemporaryPassword(length = 8): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => TEMP_PASSWORD_CHARS[b % TEMP_PASSWORD_CHARS.length]).join('');
}

function toWhatsAppNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.startsWith('0') ? `233${digits.slice(1)}` : digits;
}

interface PasswordResetTarget {
  riderId: string;
  name: string;
  phone: string;
}

export const AdminRidersPage: React.FC = () => {
  const [riders, setRiders] = useState<RiderWithStats[]>([]);

  // Admin-assisted password reset
  const [resetRequests, setResetRequests] = useState<
    Array<{ id: string; riderId: string; riderName: string; riderPhone: string; createdAt: string }>
  >([]);
  const [resetTarget, setResetTarget] = useState<PasswordResetTarget | null>(null);
  const [tempPassword, setTempPassword] = useState('');
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetCompletedPassword, setResetCompletedPassword] = useState<string | null>(null);
  const [copiedTempPassword, setCopiedTempPassword] = useState(false);
  const [dismissingRequestId, setDismissingRequestId] = useState<string | null>(null);
  const [filteredRiders, setFilteredRiders] = useState<RiderWithStats[]>([]);
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [verificationFilter, setVerificationFilter] = useState<'all' | RiderVerificationStatus>('all');
  const [parcelFilter, setParcelFilter] = useState<'all' | 'allowed' | 'not_allowed'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  // Modal & Action State
  const [selectedRider, setSelectedRider] = useState<RiderWithStats | null>(null);
  const [riderDocs, setRiderDocs] = useState<RiderVerificationDocument[]>([]);
  const [riderTrips, setRiderTrips] = useState<Order[]>([]);
  const [riderRatings, setRiderRatings] = useState<OrderRatingRecord[]>([]);
  const [loadingModalData, setLoadingModalData] = useState(false);

  // Status Change Dialog
  const [promptAction, setPromptAction] = useState<{
    rider: RiderWithStats;
    targetStatus: RiderVerificationStatus;
    title: string;
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [submittingAction, setSubmittingAction] = useState(false);
  const [togglingAvailabilityId, setTogglingAvailabilityId] = useState<string | null>(null);
  const [togglingParcelId, setTogglingParcelId] = useState<string | null>(null);

  // Commission Revenue, Manual MoMo Top-Ups, Payment Settings & Refund Requests
  const [commissionRevenue, setCommissionRevenue] = useState<number>(0);
  const [pendingTopups, setPendingTopups] = useState<
    Array<{
      id: string;
      riderId: string;
      riderName: string;
      riderPhone: string;
      amount: number;
      momoNetwork: string;
      senderPhone: string;
      transactionId: string;
      status: 'pending' | 'approved' | 'rejected';
      createdAt: string;
    }>
  >([]);
  const [reviewingTopupId, setReviewingTopupId] = useState<string | null>(null);
  const [verifiedAmounts, setVerifiedAmounts] = useState<Record<string, string>>({});
  const [forwardedReceipts, setForwardedReceipts] = useState<AdminForwardedMomoReceipt[]>([]);
  const [forwardedSmsInput, setForwardedSmsInput] = useState('');
  const [savingForwardedSms, setSavingForwardedSms] = useState(false);
  const [smsCompareFeedback, setSmsCompareFeedback] = useState<string | null>(null);
  const [momoNumber, setMomoNumber] = useState('0245660622');
  const [momoName, setMomoName] = useState('Meyourm Enterprise');
  const [momoNetwork, setMomoNetwork] = useState('MTN MoMo');
  const [editingMomo, setEditingMomo] = useState(false);
  const [savingMomo, setSavingMomo] = useState(false);

  const [refundRequests, setRefundRequests] = useState<
    Array<{
      id: string;
      orderId: string;
      orderReference: string;
      riderId: string;
      riderName: string;
      riderPhone: string;
      reason: string;
      chargeType: 'wallet' | 'free_ride';
      amount: number;
      status: 'pending' | 'approved' | 'rejected';
      createdAt: string;
    }>
  >([]);
  const [reviewingRefundId, setReviewingRefundId] = useState<string | null>(null);

  const fetchRiders = useCallback(async () => {
    setLoading(true);
    try {
      const [data, pendingRefunds, totalRev, topups, paySettings, smsReceipts] = await Promise.all([
        adminService.getAllRiders(),
        adminService.getPendingRefundRequests(),
        adminService.getCommissionRevenueTotal(),
        adminService.getPendingManualTopups(),
        adminService.getPaymentSettings(),
        adminService.getForwardedMomoReceipts()
      ]);
      setRiders(data);
      setRefundRequests(pendingRefunds);
      setCommissionRevenue(totalRev);
      setPendingTopups(topups);
      setMomoNumber(paySettings.momoNumber);
      setMomoName(paySettings.momoName);
      setMomoNetwork(paySettings.momoNetwork);
      setForwardedReceipts(smsReceipts);
      adminService.getPasswordResetRequests().then(setResetRequests).catch(() => {});

      // Automatically pre-fill Actual SMS Amount box whenever a forwarded MoMo SMS matches a rider's TxID!
      const receiptMap = new Map<string, number>();
      for (const r of smsReceipts) {
        receiptMap.set(r.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), r.smsAmount);
      }
      setVerifiedAmounts((prev) => {
        const next = { ...prev };
        for (const req of topups) {
          const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          const matchedAmt = receiptMap.get(cleanTx);
          if (matchedAmt != null) {
            next[req.id] = String(matchedAmt);
          }
        }
        return next;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const handleForwardMomoSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forwardedSmsInput.trim() || savingForwardedSms) return;
    setSavingForwardedSms(true);
    setSmsCompareFeedback(null);
    try {
      const res = await adminService.forwardMomoSmsToSystem(forwardedSmsInput);
      if (!res.success) {
        setSmsCompareFeedback(`⚠️ ${res.error}`);
        return;
      }
      setForwardedSmsInput('');
      await fetchRiders();
      const summary = res.parsedReceipts
        .map((r) => `TxID ${r.transactionId} (GH₵ ${r.smsAmount.toFixed(2)})`)
        .join(', ');
      setSmsCompareFeedback(
        `✅ Forwarded ${res.savedCount} MoMo SMS receipt${res.savedCount > 1 ? 's' : ''} to system: ${summary}. Automatically compared against rider Payment IDs below!`
      );
    } finally {
      setSavingForwardedSms(false);
    }
  };

  const forwardedSmsMap = new Map<string, AdminForwardedMomoReceipt>();
  for (const r of forwardedReceipts) {
    forwardedSmsMap.set(r.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), r);
  }

  const handleReviewTopup = async (
    requestId: string,
    decision: 'approved' | 'rejected',
    defaultAmount?: number
  ) => {
    if (reviewingTopupId) return;
    let numericVerified: number | undefined = undefined;
    if (decision === 'approved') {
      const rawVal = verifiedAmounts[requestId] ?? (defaultAmount != null ? String(defaultAmount) : '');
      numericVerified = Number(rawVal);
      if (!Number.isFinite(numericVerified) || numericVerified <= 0) {
        alert('Please enter the actual MoMo SMS amount received (in GH₵).');
        return;
      }
    }

    setReviewingTopupId(requestId);
    try {
      const res = await adminService.reviewManualTopup(
        requestId,
        decision,
        decision === 'rejected' ? 'Rejected: MoMo SMS amount or Transaction ID mismatch' : undefined,
        numericVerified
      );
      if (res.success) {
        await fetchRiders();
      } else {
        alert(res.error || 'Could not update deposit request.');
      }
    } finally {
      setReviewingTopupId(null);
    }
  };

  const handleSaveMomoSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!momoNumber.trim() || !momoName.trim() || savingMomo) return;
    setSavingMomo(true);
    try {
      const res = await adminService.updatePaymentSettings({
        momoNumber: momoNumber.trim(),
        momoName: momoName.trim(),
        momoNetwork
      });
      if (res.success) {
        setEditingMomo(false);
      }
    } finally {
      setSavingMomo(false);
    }
  };

  const handleOpenPasswordReset = (target: PasswordResetTarget) => {
    setResetTarget(target);
    setTempPassword(generateTemporaryPassword());
    setIdentityConfirmed(false);
    setResetError(null);
    setResetCompletedPassword(null);
    setCopiedTempPassword(false);
  };

  const handleClosePasswordReset = () => {
    setResetTarget(null);
    setTempPassword('');
    setIdentityConfirmed(false);
    setResetError(null);
    setResetCompletedPassword(null);
  };

  const handleConfirmPasswordReset = async () => {
    if (!resetTarget || resettingPassword) return;
    if (!identityConfirmed) {
      setResetError('Call the rider on their registered number and confirm it is them first.');
      return;
    }
    const pwd = tempPassword.trim();
    if (pwd.length < 6) {
      setResetError('Temporary password must be at least 6 characters.');
      return;
    }
    setResettingPassword(true);
    setResetError(null);
    try {
      const res = await adminService.resetRiderPassword(resetTarget.riderId, pwd);
      if (!res.success) {
        setResetError(res.error || 'Could not reset password.');
        return;
      }
      setResetCompletedPassword(pwd);
      setResetRequests((prev) => prev.filter((r) => r.riderId !== resetTarget.riderId));
    } finally {
      setResettingPassword(false);
    }
  };

  const handleDismissResetRequest = async (requestId: string) => {
    if (dismissingRequestId) return;
    setDismissingRequestId(requestId);
    try {
      const res = await adminService.dismissPasswordResetRequest(requestId);
      if (res.success) {
        setResetRequests((prev) => prev.filter((r) => r.id !== requestId));
      }
    } finally {
      setDismissingRequestId(null);
    }
  };

  const handleReviewRefund = async (refundId: string, decision: 'approved' | 'rejected') => {
    if (reviewingRefundId) return;
    setReviewingRefundId(refundId);
    try {
      const res = await adminService.reviewRefundRequest(refundId, decision);
      if (res.success) {
        await fetchRiders();
      }
    } finally {
      setReviewingRefundId(null);
    }
  };

  useEffect(() => {
    fetchRiders();
  }, [fetchRiders]);

  // Live Realtime updates for incoming rider password reset requests
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;

    const channel = supabase
      .channel('admin-rider-password-reset-requests')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'rider_password_reset_requests' },
        () => {
          adminService.getPasswordResetRequests().then(setResetRequests).catch(() => {});
        }
      )
      .subscribe();

    return () => {
      supabase?.removeChannel(channel);
    };
  }, []);

  // Filter logic
  useEffect(() => {
    let result = [...riders];

    if (availabilityFilter === 'online') {
      result = result.filter((r) => r.isAvailable);
    } else if (availabilityFilter === 'offline') {
      result = result.filter((r) => !r.isAvailable);
    }

    if (verificationFilter !== 'all') {
      result = result.filter((r) => r.verificationStatus === verificationFilter);
    }

    if (parcelFilter === 'allowed') {
      result = result.filter((r) => Boolean(r.canDeliverParcels));
    } else if (parcelFilter === 'not_allowed') {
      result = result.filter((r) => !r.canDeliverParcels);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter(
        (r) =>
          r.fullName.toLowerCase().includes(q) ||
          r.phoneNumber.toLowerCase().includes(q) ||
          r.motorcycleRegistration.toLowerCase().includes(q) ||
          r.operatingArea.toLowerCase().includes(q) ||
          r.motorcycleModel.toLowerCase().includes(q) ||
          (r.referredBy || '').toLowerCase().includes(q)
      );
    }

    setFilteredRiders(result);
  }, [riders, availabilityFilter, verificationFilter, parcelFilter, searchQuery]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await fetchRiders();
    setRefreshing(false);
  };

  const handleCopy = (phone: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

  const handleOpenProfile = async (rider: RiderWithStats) => {
    setSelectedRider(rider);
    setLoadingModalData(true);
    try {
      const [docs, tripsResult, ratingsResult] = await Promise.all([
        adminService.getRiderDocuments(rider.id),
        adminService.getTrips({ riderId: rider.id, pageSize: 10 }),
        adminService.getAllOrderRatings(rider.id)
      ]);
      setRiderDocs(docs);
      setRiderTrips(tripsResult.trips);
      setRiderRatings(ratingsResult);
    } finally {
      setLoadingModalData(false);
    }
  };

  const handleToggleParcelEligibility = async (rider: RiderWithStats) => {
    const nextAllowed = !rider.canDeliverParcels;
    setTogglingParcelId(rider.id);
    try {
      const res = await adminService.setRiderParcelEligibility(rider.id, nextAllowed);
      if (res.success) {
        setRiders((prev) =>
          prev.map((r) => (r.id === rider.id ? { ...r, canDeliverParcels: nextAllowed } : r))
        );
        if (selectedRider && selectedRider.id === rider.id) {
          setSelectedRider((prev) => (prev ? { ...prev, canDeliverParcels: nextAllowed } : null));
        }
      } else {
        alert(res.error || 'Could not update parcel permission.');
      }
    } finally {
      setTogglingParcelId(null);
    }
  };

  const handleToggleAvailability = async (rider: RiderWithStats) => {
    const nextState = !rider.isAvailable;
    setTogglingAvailabilityId(rider.id);
    try {
      const res = await adminService.toggleRiderAvailability(rider.id, nextState);
      if (res.success) {
        setRiders((prev) =>
          prev.map((r) => (r.id === rider.id ? { ...r, isAvailable: nextState } : r))
        );
        if (selectedRider && selectedRider.id === rider.id) {
          setSelectedRider((prev) => (prev ? { ...prev, isAvailable: nextState } : null));
        }
      } else {
        alert(`Failed to update rider status: ${res.error}`);
      }
    } finally {
      setTogglingAvailabilityId(null);
    }
  };

  const executeStatusChange = async () => {
    if (!promptAction) return;
    const { rider, targetStatus } = promptAction;

    setSubmittingAction(true);
    try {
      const res = await adminService.updateRiderVerification(rider.id, targetStatus, actionReason);
      if (res.success) {
        setRiders((prev) =>
          prev.map((r) =>
            r.id === rider.id
              ? {
                  ...r,
                  verificationStatus: targetStatus,
                  isAvailable: targetStatus === 'suspended' ? false : r.isAvailable,
                  verificationNotes: actionReason,
                  verifiedAt: targetStatus === 'approved' ? new Date().toISOString() : r.verifiedAt
                }
              : r
          )
        );
        if (selectedRider && selectedRider.id === rider.id) {
          setSelectedRider((prev) =>
            prev
              ? {
                  ...prev,
                  verificationStatus: targetStatus,
                  isAvailable: targetStatus === 'suspended' ? false : prev.isAvailable,
                  verificationNotes: actionReason
                }
              : null
          );
        }
        setPromptAction(null);
        setActionReason('');

        // Notify only the specific rider whose status changed
        pushNotificationService.notifyRiderStatusChanged({
          riderId: rider.id,
          riderUserId: rider.userId,
          riderName: rider.fullName,
          status: targetStatus,
          reason: actionReason
        }).catch(() => {});
      } else {
        alert(`Failed to update verification status: ${res.error}`);
      }
    } finally {
      setSubmittingAction(false);
    }
  };

  const referrerList = useMemo(() => {
    const counts = new Map<string, { name: string; count: number }>();
    for (const rider of riders) {
      const cleaned = (rider.referredBy || '').trim().replace(/\s+/g, ' ');
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { name: cleaned, count: 1 });
      }
    }
    return Array.from(counts.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    );
  }, [riders]);

  if (loading) {
    return (
      <div className="admin-empty-state">
        <div className="admin-spinner" style={{ margin: '0 auto 16px' }} />
        <div className="admin-empty-title">Loading Fleet Directory</div>
        <p className="admin-empty-desc">Connecting to Meyourm rider database...</p>
      </div>
    );
  }

  const onlineCount = riders.filter((r) => r.isAvailable).length;
  const approvedCount = riders.filter((r) => r.verificationStatus === 'approved').length;
  const pendingCount = riders.filter((r) => r.verificationStatus === 'pending').length;

  return (
    <div>
      {/* Clean 4-Card Fleet & Revenue Summary Strip */}
      <div className="admin-grid-metrics">
        <div className="admin-metric-card accent-blue">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Rider Fleet</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-motorcycle" style={{ color: 'var(--color-primary)' }} />
            </span>
          </div>
          <div className="admin-metric-value">
            {onlineCount}
            <span style={{ fontSize: '0.9rem', fontWeight: 600, color: '#64748B', marginLeft: 4 }}>
              / {riders.length} online
            </span>
          </div>
          <span className="admin-metric-subtext">
            {approvedCount} verified &bull; {pendingCount} pending
          </span>
        </div>

        <div className="admin-metric-card accent-green">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Commission Revenue</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-wallet" style={{ color: '#059669' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: '#059669' }}>
            GH₵ {commissionRevenue.toFixed(2)}
          </div>
          <span className="admin-metric-subtext">GH₵ 3.00 per approved ride</span>
        </div>

        <div className="admin-metric-card accent-amber">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Pending MoMo</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-clock" style={{ color: '#D97706' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: pendingTopups.length > 0 ? '#D97706' : '#0F172A' }}>
            {pendingTopups.length}
          </div>
          <span className="admin-metric-subtext">Awaiting confirmation</span>
        </div>

        <div className="admin-metric-card">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Receiving MoMo</span>
            <button
              type="button"
              className="admin-action-btn"
              style={{ padding: '2px 8px', fontSize: '0.72rem' }}
              onClick={() => setEditingMomo((prev) => !prev)}
            >
              {editingMomo ? 'Close' : 'Edit'}
            </button>
          </div>
          <div className="admin-metric-value" style={{ fontSize: '1.15rem' }}>
            {momoNumber}
          </div>
          <span className="admin-metric-subtext">
            {momoName} &bull; {momoNetwork}
          </span>
        </div>
      </div>

      {editingMomo && (
        <form
          onSubmit={handleSaveMomoSettings}
          style={{
            marginBottom: 16,
            padding: 14,
            background: '#FFFFFF',
            border: '1px solid #CBD5E1',
            borderRadius: 12,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center'
          }}
        >
          <input
            type="text"
            value={momoNumber}
            onChange={(e) => setMomoNumber(e.target.value)}
            placeholder="MoMo Number"
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', flex: '1 1 160px' }}
            required
          />
          <input
            type="text"
            value={momoName}
            onChange={(e) => setMomoName(e.target.value)}
            placeholder="Account Name"
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', flex: '1 1 160px' }}
            required
          />
          <select
            value={momoNetwork}
            onChange={(e) => setMomoNetwork(e.target.value)}
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1' }}
          >
            <option value="MTN MoMo">MTN MoMo</option>
            <option value="Telecel Cash">Telecel Cash</option>
            <option value="AT Money">AT Money</option>
          </select>
          <button type="submit" className="admin-action-btn success" disabled={savingMomo}>
            {savingMomo ? 'Saving...' : 'Save MoMo'}
          </button>
        </form>
      )}

      {/* Rider "Forgot password?" Requests */}
      {resetRequests.length > 0 && (
        <div
          style={{
            marginBottom: 16,
            padding: 14,
            background: '#FFFBEB',
            border: '1px solid #FCD34D',
            borderRadius: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#92400E' }}>
            <i className="fa-solid fa-key" style={{ marginRight: 6 }} />
            Password Reset Requests ({resetRequests.length})
          </div>
          <div style={{ fontSize: '0.78rem', color: '#78350F' }}>
            Call the rider on their <strong>registered number</strong> to confirm it's really them before resetting.
          </div>
          {resetRequests.map((req) => (
            <div
              key={req.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                background: '#FFFFFF',
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid #FDE68A'
              }}
            >
              <div style={{ fontSize: '0.84rem' }}>
                <strong>{req.riderName}</strong> ({req.riderPhone})
                <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: 2 }}>
                  Requested {new Date(req.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a href={`tel:${req.riderPhone}`} className="admin-action-btn" style={{ textDecoration: 'none' }}>
                  <i className="fa-solid fa-phone" style={{ color: '#059669' }} /> Call
                </a>
                <button
                  type="button"
                  className="admin-action-btn primary"
                  onClick={() =>
                    handleOpenPasswordReset({ riderId: req.riderId, name: req.riderName, phone: req.riderPhone })
                  }
                >
                  <i className="fa-solid fa-key" /> Reset Password
                </button>
                <button
                  type="button"
                  className="admin-action-btn"
                  disabled={dismissingRequestId === req.id}
                  onClick={() => handleDismissResetRequest(req.id)}
                  title="Dismiss if the caller could not be verified"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MoMo Top-Up & Refund Approvals Banner (Always Visible at Top) */}
      <div
        style={{
          marginBottom: 16,
          padding: 14,
          background: '#EFF6FF',
          border: '1px solid #BFDBFE',
          borderRadius: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#1E3A8A' }}>
            <i className="fa-solid fa-mobile-screen-button" style={{ marginRight: 6 }} />
            MoMo Wallet Top-Up Approvals ({pendingTopups.length} Pending)
          </div>
          <button
            type="button"
            className="admin-action-btn"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            <i className={`fa-solid fa-arrows-rotate ${refreshing ? 'fa-spin' : ''}`} style={{ marginRight: 4 }} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        {/* Forward / Paste Admin MoMo SMS Box for Automatic TxID & Amount Comparison */}
        <form
          onSubmit={handleForwardMomoSms}
          style={{
            background: '#FFFFFF',
            border: '1px solid #93C5FD',
            borderRadius: 10,
            padding: '10px 12px'
          }}
        >
          <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#1E3A8A', marginBottom: 6 }}>
            📲 Forward / Paste Your MoMo SMS Transaction Here for Automatic TxID &amp; Amount Comparison ({forwardedReceipts.length} Stored)
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              value={forwardedSmsInput}
              onChange={(e) => setForwardedSmsInput(e.target.value)}
              placeholder="Paste MoMo SMS here"
              style={{
                flex: '1 1 180px',
                minWidth: 0,
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px solid #CBD5E1',
                fontSize: '0.8rem'
              }}
            />
            <button
              type="submit"
              className="admin-action-btn primary"
              disabled={savingForwardedSms || !forwardedSmsInput.trim()}
            >
              {savingForwardedSms ? 'Comparing...' : 'Save & Compare TxID'}
            </button>
          </div>
          {smsCompareFeedback && (
            <div style={{ marginTop: 6, fontSize: '0.76rem', fontWeight: 700, color: smsCompareFeedback.startsWith('✅') ? '#065F46' : '#991B1B' }}>
              {smsCompareFeedback}
            </div>
          )}
        </form>

        {pendingTopups.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: '#475569' }}>
            No top-up requests.
          </div>
        ) : (
          pendingTopups.map((req) => {
            const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
            const matchedSms = forwardedSmsMap.get(cleanTx);
            const isExactMatch = matchedSms != null && Math.abs(matchedSms.smsAmount - req.amount) < 0.01;
            const isAmountMismatch = matchedSms != null && Math.abs(matchedSms.smsAmount - req.amount) >= 0.01;
            const verifyVal =
              verifiedAmounts[req.id] ??
              (matchedSms ? String(matchedSms.smsAmount) : String(req.amount));
            const verifyNum = Number(verifyVal) || 0;
            return (
              <div
                key={req.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                  background: isAmountMismatch ? '#FEF2F2' : isExactMatch ? '#F0FDF4' : '#FFFFFF',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: `1.5px solid ${isAmountMismatch ? '#DC2626' : isExactMatch ? '#16A34A' : '#BFDBFE'}`
                }}
              >
                <div style={{ fontSize: '0.82rem' }}>
                  <strong>{req.riderName}</strong> ({req.riderPhone}) &bull;{' '}
                  <span>Rider Claimed: </span>
                  <strong style={{ color: isAmountMismatch ? '#DC2626' : '#15803D' }}>
                    GH₵ {req.amount.toFixed(2)}
                  </strong>{' '}
                  &bull; <span>{req.momoNetwork}</span>
                  <div style={{ color: '#1E3A8A', fontSize: '0.78rem', fontWeight: 700, marginTop: 2 }}>
                    Tx ID: {req.transactionId}
                  </div>
                  <div style={{ marginTop: 4, fontSize: '0.76rem', fontWeight: 800 }}>
                    {isExactMatch ? (
                      <span style={{ color: '#065F46' }}>
                        ✅ Exact SMS Match (Your MoMo SMS: GH₵ {matchedSms.smsAmount.toFixed(2)})
                      </span>
                    ) : isAmountMismatch ? (
                      <span style={{ color: '#DC2626' }}>
                        🚨 CHEAT ALERT! Your forwarded MoMo SMS for this TxID is GH₵ {matchedSms.smsAmount.toFixed(2)} (Rider claimed GH₵ {req.amount.toFixed(2)})
                      </span>
                    ) : (
                      <span style={{ color: '#64748B', fontWeight: 600 }}>
                        ⏳ Paste your MoMo SMS above for automatic TxID comparison
                      </span>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      background: '#FFFBEB',
                      border: '1.5px solid #D97706',
                      borderRadius: 8,
                      padding: '4px 8px'
                    }}
                    title="Verify or adjust to the exact GHS amount received on your phone's MoMo SMS receipt"
                  >
                    <span style={{ fontSize: '0.73rem', fontWeight: 800, color: '#92400E', marginRight: 6 }}>
                      Actual SMS GH₵:
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={5000}
                      step="0.5"
                      value={verifyVal}
                      onChange={(e) =>
                        setVerifiedAmounts((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      style={{
                        width: 68,
                        border: 'none',
                        background: 'transparent',
                        fontWeight: 800,
                        fontSize: '0.88rem',
                        color: '#0F172A',
                        outline: 'none'
                      }}
                      aria-label="Actual MoMo SMS amount received"
                    />
                  </div>
                  <button
                    type="button"
                    className="admin-action-btn success"
                    disabled={reviewingTopupId === req.id || verifyNum <= 0}
                    onClick={() => handleReviewTopup(req.id, 'approved', verifyNum)}
                  >
                    {reviewingTopupId === req.id ? '...' : `Approve & Credit GH₵ ${verifyNum.toFixed(2)}`}
                  </button>
                  <button
                    type="button"
                    className="admin-action-btn danger"
                    disabled={reviewingTopupId === req.id}
                    onClick={() => handleReviewTopup(req.id, 'rejected', req.amount)}
                  >
                    Reject
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {refundRequests.length > 0 && (
        <div
          style={{
            marginBottom: 16,
            padding: 14,
            background: '#FFFBEB',
            border: '1px solid #FDE68A',
            borderRadius: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#92400E' }}>
            Pending Rider Refund Requests ({refundRequests.length})
          </div>
          {refundRequests.map((req) => (
            <div
              key={req.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                background: '#FFFFFF',
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid #FDE68A'
              }}
            >
              <div style={{ fontSize: '0.82rem' }}>
                <strong>{req.riderName}</strong> ({req.riderPhone}) &bull;{' '}
                <strong>{req.orderReference}</strong> &bull;{' '}
                <span style={{ color: '#B45309', fontWeight: 700 }}>
                  {req.chargeType === 'free_ride' ? '1 Free Ride' : `GH₵ ${req.amount.toFixed(2)}`}
                </span>
                <div style={{ color: '#64748B', fontSize: '0.76rem', marginTop: 2 }}>
                  Reason: {req.reason}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="admin-action-btn success"
                  disabled={reviewingRefundId === req.id}
                  onClick={() => handleReviewRefund(req.id, 'approved')}
                >
                  {reviewingRefundId === req.id ? '...' : 'Approve Refund'}
                </button>
                <button
                  type="button"
                  className="admin-action-btn danger"
                  disabled={reviewingRefundId === req.id}
                  onClick={() => handleReviewRefund(req.id, 'rejected')}
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Main Table Card */}
      <div className="admin-card">
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-motorcycle" style={{ color: 'var(--color-primary)', marginRight: 8 }} />
              <span>Rider Fleet Directory ({filteredRiders.length})</span>
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: 2 }}>
              All registered riders
            </div>
          </div>

          <button
            type="button"
            className="admin-action-btn primary"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            {refreshing ? (
              <>
                <i className="fa-solid fa-arrows-rotate fa-spin" style={{ marginRight: 6 }} />
                Refreshing...
              </>
            ) : (
              <>
                <i className="fa-solid fa-arrows-rotate" style={{ marginRight: 6 }} />
                Refresh Fleet
              </>
            )}
          </button>
        </div>

        <div className="admin-card-body">
          {/* Quick Filter Pill Chips */}
          <div className="admin-pill-group" style={{ marginBottom: 16 }}>
            <button
              type="button"
              className={`admin-filter-btn ${verificationFilter === 'all' && availabilityFilter === 'all' && parcelFilter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setVerificationFilter('all');
                setAvailabilityFilter('all');
                setParcelFilter('all');
              }}
            >
              All Riders ({riders.length})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${availabilityFilter === 'online' ? 'active' : ''}`}
              onClick={() => setAvailabilityFilter(availabilityFilter === 'online' ? 'all' : 'online')}
            >
              <i className="fa-solid fa-circle-dot" style={{ color: '#059669', marginRight: 4 }} />
              Online ({onlineCount})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${availabilityFilter === 'offline' ? 'active' : ''}`}
              onClick={() => setAvailabilityFilter(availabilityFilter === 'offline' ? 'all' : 'offline')}
            >
              <i className="fa-regular fa-circle" style={{ color: '#94A3B8', marginRight: 4 }} />
              Offline ({riders.length - onlineCount})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${verificationFilter === 'pending' ? 'active' : ''}`}
              onClick={() => setVerificationFilter(verificationFilter === 'pending' ? 'all' : 'pending')}
            >
              <i className="fa-solid fa-clock" style={{ color: '#D97706', marginRight: 4 }} />
              Pending ({pendingCount})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${verificationFilter === 'approved' ? 'active' : ''}`}
              onClick={() => setVerificationFilter(verificationFilter === 'approved' ? 'all' : 'approved')}
            >
              <i className="fa-solid fa-circle-check" style={{ color: '#059669', marginRight: 4 }} />
              Approved ({approvedCount})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${parcelFilter === 'allowed' ? 'active' : ''}`}
              onClick={() => setParcelFilter(parcelFilter === 'allowed' ? 'all' : 'allowed')}
            >
              <i className="fa-solid fa-box" style={{ color: '#063A9B', marginRight: 4 }} />
              Parcel Riders ({riders.filter((r) => r.canDeliverParcels).length})
            </button>
          </div>

          {/* Search Toolbar */}
          <div className="admin-toolbar">
            <div className="admin-search-wrap">
              <span className="admin-search-icon">
                <i className="fa-solid fa-magnifying-glass" />
              </span>
              <input
                type="text"
                className="admin-search-input"
                placeholder="Search by name, phone, plate, or area..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="admin-filter-group">
              <select
                className="admin-select"
                value={verificationFilter}
                onChange={(e) => setVerificationFilter(e.target.value as 'all' | RiderVerificationStatus)}
                title="Filter by verification"
              >
                <option value="all">Verification: All</option>
                <option value="approved">Approved</option>
                <option value="pending">Pending</option>
                <option value="rejected">Rejected</option>
                <option value="suspended">Suspended</option>
              </select>

              <select
                className="admin-select"
                value={availabilityFilter}
                onChange={(e) => setAvailabilityFilter(e.target.value as 'all' | 'online' | 'offline')}
                title="Filter by availability"
              >
                <option value="all">Duty: All</option>
                <option value="online">Online Only</option>
                <option value="offline">Offline Only</option>
              </select>
            </div>
          </div>

          {/* Table or Cards */}
          {filteredRiders.length === 0 ? (
            <div className="admin-empty-state">
              <div className="admin-empty-icon">
                <i className="fa-solid fa-motorcycle" />
              </div>
              <div className="admin-empty-title">No Riders Found</div>
              <p className="admin-empty-desc">
                {riders.length === 0
                  ? 'No riders have registered in the database yet.'
                  : 'No riders match your search or filter criteria.'}
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table View (>= 769px) */}
              <div className="admin-desktop-table-view">
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Rider Profile</th>
                        <th>Contact Phone</th>
                        <th>Motorcycle Details</th>
                        <th>Operating Area</th>
                        <th>Rating</th>
                        <th>Wallet</th>
                        <th>Duty</th>
                        <th>Verification</th>
                        <th>Parcels</th>
                        <th>Rides</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRiders.map((rider) => (
                        <tr key={rider.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              {rider.profilePhotoUrl ? (
                                <img
                                  src={rider.profilePhotoUrl}
                                  alt={rider.fullName}
                                  style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover' }}
                                />
                              ) : (
                                <div
                                  style={{
                                    width: 38,
                                    height: 38,
                                    borderRadius: '50%',
                                    backgroundColor: 'var(--color-primary)',
                                    color: '#FFFFFF',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontWeight: 700,
                                    fontSize: '0.85rem'
                                  }}
                                >
                                  {rider.fullName.charAt(0).toUpperCase()}
                                </div>
                              )}
                              <div>
                                <button
                                  type="button"
                                  onClick={() => handleOpenProfile(rider)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    fontWeight: 700,
                                    color: 'var(--color-dark-navy)',
                                    cursor: 'pointer',
                                    padding: 0,
                                    textAlign: 'left'
                                  }}
                                >
                                  {rider.fullName}
                                </button>
                                <div style={{ fontSize: '0.725rem', color: '#64748B' }}>
                                  Reg: {new Date(rider.createdAt).toLocaleDateString()}
                                </div>
                                {rider.referredBy && (
                                  <div style={{ fontSize: '0.72rem', color: '#063A9B', fontWeight: 600 }}>
                                    Ref: {rider.referredBy}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="admin-copy-pill"
                              onClick={(e) => handleCopy(rider.phoneNumber, e)}
                            >
                              {rider.phoneNumber}
                              <span>{copiedPhone === rider.phoneNumber ? <i className="fa-solid fa-check" /> : <i className="fa-regular fa-copy" />}</span>
                            </button>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{rider.motorcycleRegistration}</div>
                            <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
                              {rider.motorcycleModel} ({rider.motorcycleColour})
                            </div>
                          </td>
                          <td>{rider.operatingArea}</td>
                          <td>
                            {rider.averageRating != null && (rider.totalRatings || 0) > 0 ? (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  fontWeight: 700,
                                  fontSize: '0.82rem',
                                  color: '#B45309',
                                  background: '#FEF3C7',
                                  padding: '3px 8px',
                                  borderRadius: 999
                                }}
                              >
                                ★ {rider.averageRating.toFixed(1)} ({rider.totalRatings})
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.78rem', color: '#94A3B8' }}>No ratings</span>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>
                              GH₵ {(rider.walletBalance ?? 0).toFixed(2)}
                            </div>
                            {(rider.freeRidesRemaining ?? 0) > 0 && (
                              <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#0B57D0' }}>
                                {rider.freeRidesRemaining} free left
                              </div>
                            )}
                          </td>
                          <td>
                            <span className={`status-badge ${rider.isAvailable ? 'online' : 'offline'}`}>
                              {rider.isAvailable ? (
                                <>
                                  <i className="fa-solid fa-circle-dot" style={{ marginRight: 4 }} /> Online
                                </>
                              ) : (
                                <>
                                  <i className="fa-regular fa-circle" style={{ marginRight: 4 }} /> Offline
                                </>
                              )}
                            </span>
                          </td>
                          <td>
                            <span className={`status-badge ${rider.verificationStatus}`}>
                              {rider.verificationStatus}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              className={`admin-action-btn ${rider.canDeliverParcels ? 'primary' : ''}`}
                              disabled={togglingParcelId === rider.id}
                              onClick={() => handleToggleParcelEligibility(rider)}
                              title={
                                rider.canDeliverParcels
                                  ? 'Click to remove parcel delivery access'
                                  : 'Click to allow this rider to deliver parcels'
                              }
                              style={{ whiteSpace: 'nowrap' }}
                            >
                              <i
                                className={`fa-solid ${rider.canDeliverParcels ? 'fa-box-open' : 'fa-box'}`}
                                style={{ marginRight: 5 }}
                              />
                              {togglingParcelId === rider.id
                                ? 'Saving...'
                                : rider.canDeliverParcels
                                ? 'Allowed'
                                : 'Rides Only'}
                            </button>
                          </td>
                          <td>
                            <strong style={{ color: '#059669' }}>
                              {rider.totalCompletedRides}
                            </strong>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="admin-action-btn"
                                onClick={() => handleOpenProfile(rider)}
                              >
                                Profile
                              </button>

                              {rider.verificationStatus !== 'approved' && (
                                <button
                                  type="button"
                                  className="admin-action-btn success"
                                  onClick={() =>
                                    setPromptAction({
                                      rider,
                                      targetStatus: 'approved',
                                      title: rider.verificationStatus === 'suspended'
                                        ? `Reactivate & Approve Rider: ${rider.fullName}`
                                        : `Approve Rider: ${rider.fullName}`
                                    })
                                  }
                                >
                                  <i className="fa-solid fa-check" style={{ marginRight: 4 }} />
                                  {rider.verificationStatus === 'suspended' ? 'Reactivate' : 'Approve'}
                                </button>
                              )}

                              {rider.verificationStatus === 'pending' && (
                                <button
                                  type="button"
                                  className="admin-action-btn danger"
                                  onClick={() =>
                                    setPromptAction({
                                      rider,
                                      targetStatus: 'suspended',
                                      title: `Decline & Suspend Rider: ${rider.fullName}`
                                    })
                                  }
                                >
                                  <i className="fa-solid fa-ban" style={{ marginRight: 4 }} /> Decline
                                </button>
                              )}

                              {rider.verificationStatus === 'approved' && (
                                <button
                                  type="button"
                                  className="admin-action-btn danger"
                                  onClick={() =>
                                    setPromptAction({
                                      rider,
                                      targetStatus: 'suspended',
                                      title: `Suspend Rider: ${rider.fullName}`
                                    })
                                  }
                                >
                                  <i className="fa-solid fa-pause" style={{ marginRight: 4 }} /> Suspend
                                </button>
                              )}

                              <button
                                type="button"
                                className={`admin-action-btn ${rider.isAvailable ? 'danger' : 'success'}`}
                                disabled={togglingAvailabilityId === rider.id}
                                onClick={() => handleToggleAvailability(rider)}
                                title={rider.isAvailable ? 'Toggle Offline' : 'Toggle Online'}
                              >
                                {rider.isAvailable ? 'Set Off' : 'Set On'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards View (< 769px) */}
              <div className="admin-mobile-card-list">
                {filteredRiders.map((rider) => (
                  <div key={rider.id} className="admin-mobile-card">
                    <div className="admin-mcard-top">
                      <div className="admin-mcard-title-group">
                        <span className="admin-mcard-title">{rider.fullName}</span>
                        <span
                          style={{
                            marginLeft: 8,
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            color: '#B45309',
                            background: '#FEF3C7',
                            padding: '2px 7px',
                            borderRadius: 999
                          }}
                        >
                          ★{' '}
                          {rider.averageRating != null && (rider.totalRatings || 0) > 0
                            ? `${rider.averageRating.toFixed(1)} (${rider.totalRatings})`
                            : 'New'}
                        </span>
                      </div>
                      <span className={`status-badge ${rider.isAvailable ? 'online' : 'offline'}`}>
                        {rider.isAvailable ? (
                          <>
                            <i className="fa-solid fa-circle-dot" style={{ marginRight: 4 }} /> Online
                          </>
                        ) : (
                          <>
                            <i className="fa-regular fa-circle" style={{ marginRight: 4 }} /> Offline
                          </>
                        )}
                      </span>
                    </div>

                    <div className="admin-mcard-body">
                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Contact:</span>
                        <button
                          type="button"
                          className="admin-copy-pill"
                          onClick={(e) => handleCopy(rider.phoneNumber, e)}
                        >
                          {rider.phoneNumber}
                          <span>{copiedPhone === rider.phoneNumber ? <i className="fa-solid fa-check" /> : <i className="fa-regular fa-copy" />}</span>
                        </button>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Plate & Bike:</span>
                        <span className="admin-mcard-value">
                          {rider.motorcycleRegistration} ({rider.motorcycleModel})
                        </span>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Verification:</span>
                        <span className={`status-badge ${rider.verificationStatus}`}>
                          {rider.verificationStatus}
                        </span>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Parcels:</span>
                        <button
                          type="button"
                          className={`admin-action-btn ${rider.canDeliverParcels ? 'primary' : ''}`}
                          disabled={togglingParcelId === rider.id}
                          onClick={() => handleToggleParcelEligibility(rider)}
                          style={{ padding: '4px 10px', fontSize: '0.76rem' }}
                        >
                          <i
                            className={`fa-solid ${rider.canDeliverParcels ? 'fa-box-open' : 'fa-box'}`}
                            style={{ marginRight: 5 }}
                          />
                          {togglingParcelId === rider.id
                            ? 'Saving...'
                            : rider.canDeliverParcels
                            ? 'Parcel Approved'
                            : 'Allow Parcels'}
                        </button>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Wallet:</span>
                        <span className="admin-mcard-value">
                          <strong>GH₵ {(rider.walletBalance ?? 0).toFixed(2)}</strong>
                          {(rider.freeRidesRemaining ?? 0) > 0 && (
                            <span style={{ color: '#0B57D0', marginLeft: 6, fontSize: '0.75rem', fontWeight: 600 }}>
                              ({rider.freeRidesRemaining} free left)
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Area & Rides:</span>
                        <span className="admin-mcard-value">
                          {rider.operatingArea} • <strong>{rider.totalCompletedRides} rides</strong>
                        </span>
                      </div>

                      {rider.referredBy && (
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Referred By:</span>
                          <span className="admin-mcard-value">{rider.referredBy}</span>
                        </div>
                      )}
                    </div>

                    {/* Mobile Touch Action Row */}
                    <div className="admin-mcard-actions">
                      <button
                        type="button"
                        className="admin-action-btn primary"
                        style={{ flex: 1 }}
                        onClick={() => handleOpenProfile(rider)}
                      >
                        <i className="fa-solid fa-user" style={{ marginRight: 4 }} /> Profile
                      </button>

                      {rider.verificationStatus !== 'approved' && (
                        <button
                          type="button"
                          className="admin-action-btn success"
                          onClick={() =>
                            setPromptAction({
                              rider,
                              targetStatus: 'approved',
                              title: rider.verificationStatus === 'suspended'
                                ? `Reactivate & Approve Rider: ${rider.fullName}`
                                : `Approve Rider: ${rider.fullName}`
                            })
                          }
                        >
                          <i className="fa-solid fa-check" style={{ marginRight: 4 }} />
                          {rider.verificationStatus === 'suspended' ? 'Reactivate' : 'Approve'}
                        </button>
                      )}

                      {rider.verificationStatus === 'pending' && (
                        <button
                          type="button"
                          className="admin-action-btn danger"
                          onClick={() =>
                            setPromptAction({
                              rider,
                              targetStatus: 'suspended',
                              title: `Decline & Suspend Rider: ${rider.fullName}`
                            })
                          }
                        >
                          <i className="fa-solid fa-ban" style={{ marginRight: 4 }} /> Decline
                        </button>
                      )}

                      {rider.verificationStatus === 'approved' && (
                        <button
                          type="button"
                          className="admin-action-btn danger"
                          onClick={() =>
                            setPromptAction({
                              rider,
                              targetStatus: 'suspended',
                              title: `Suspend Rider: ${rider.fullName}`
                            })
                          }
                        >
                          <i className="fa-solid fa-pause" style={{ marginRight: 4 }} /> Suspend
                        </button>
                      )}

                      <button
                        type="button"
                        className={`admin-action-btn ${rider.isAvailable ? 'danger' : 'success'}`}
                        disabled={togglingAvailabilityId === rider.id}
                        onClick={() => handleToggleAvailability(rider)}
                      >
                        {rider.isAvailable ? 'Set Off' : 'Set On'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Referrers Summary Card (Name & number of times appeared) */}
      <div className="admin-card" style={{ marginTop: 20 }}>
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-user-group" style={{ color: 'var(--color-primary)', marginRight: 8 }} />
              <span>Referrers ({referrerList.length})</span>
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: 2 }}>
              Names entered on rider registration and how many times each appeared
            </div>
          </div>
        </div>
        <div className="admin-card-body">
          {referrerList.length === 0 ? (
            <div style={{ fontSize: '0.86rem', color: '#64748B', padding: '12px 0' }}>
              No referrers recorded yet.
            </div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Referrer Name</th>
                    <th style={{ textAlign: 'right' }}>Times Appeared</th>
                  </tr>
                </thead>
                <tbody>
                  {referrerList.map((ref) => (
                    <tr key={ref.name.toLowerCase()}>
                      <td style={{ fontWeight: 600, color: 'var(--color-dark-navy)' }}>
                        {ref.name}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            minWidth: 32,
                            textAlign: 'center',
                            padding: '3px 10px',
                            borderRadius: 999,
                            background: '#EFF6FF',
                            color: '#063A9B',
                            fontWeight: 700,
                            fontSize: '0.82rem'
                          }}
                        >
                          {ref.count}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* =====================================================================
          ACTION PROMPT MODAL / BOTTOM SHEET (APPROVE / REJECT / SUSPEND)
      ===================================================================== */}
      {promptAction && (
        <div className="admin-modal-overlay" onClick={() => setPromptAction(null)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">{promptAction.title}</h3>
              <button
                type="button"
                className="admin-modal-close"
                onClick={() => setPromptAction(null)}
                aria-label="Close"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="admin-modal-body">
              <p style={{ fontSize: '0.9rem', color: '#475569', marginBottom: 14, lineHeight: 1.5 }}>
                Confirm changing verification status for <strong>{promptAction.rider.fullName}</strong> to{' '}
                <strong style={{ textTransform: 'uppercase' }}>{promptAction.targetStatus}</strong>.
              </p>

              {promptAction.targetStatus !== 'approved' && (
                <div className="admin-form-group">
                  <label className="admin-form-label">
                    Reason / Notes (recorded in permanent audit log):
                  </label>
                  <textarea
                    className="admin-form-textarea"
                    placeholder="Provide justification for rejection or suspension..."
                    value={actionReason}
                    onChange={(e) => setActionReason(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="admin-modal-footer">
              <button
                type="button"
                className="admin-action-btn"
                onClick={() => setPromptAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`admin-action-btn ${promptAction.targetStatus === 'approved' ? 'success' : 'danger'}`}
                disabled={submittingAction}
                onClick={executeStatusChange}
              >
                {submittingAction ? 'Updating...' : `Confirm ${promptAction.targetStatus.toUpperCase()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          RIDER PROFILE & VERIFICATION DOCUMENTS MODAL / BOTTOM SHEET
      ===================================================================== */}
      {selectedRider && (
        <div className="admin-modal-overlay" onClick={() => setSelectedRider(null)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 660 }}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">
                Rider Profile: {selectedRider.fullName}
              </h3>
              <button
                type="button"
                className="admin-modal-close"
                onClick={() => setSelectedRider(null)}
                aria-label="Close"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="admin-modal-body">
              {/* Header profile info */}
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 20 }}>
                {selectedRider.profilePhotoUrl ? (
                  <img
                    src={selectedRider.profilePhotoUrl}
                    alt={selectedRider.fullName}
                    style={{ width: 64, height: 64, borderRadius: '50%', objectFit: 'cover' }}
                  />
                ) : (
                  <div
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: '50%',
                      backgroundColor: 'var(--color-primary)',
                      color: '#FFFFFF',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '1.5rem',
                      fontWeight: 700
                    }}
                  >
                    {selectedRider.fullName.charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.2rem', color: 'var(--color-dark-navy)' }}>
                    {selectedRider.fullName}
                  </h3>
                  <div style={{ fontSize: '0.85rem', color: '#64748B', marginTop: 3 }}>
                    Phone: <strong>{selectedRider.phoneNumber}</strong> • ID: {selectedRider.id.slice(0, 8)}...
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className={`status-badge ${selectedRider.verificationStatus}`}>
                      Verification: {selectedRider.verificationStatus}
                    </span>
                    <span className={`status-badge ${selectedRider.isAvailable ? 'online' : 'offline'}`}>
                      {selectedRider.isAvailable ? (
                        <>
                          <i className="fa-solid fa-circle-dot" style={{ marginRight: 4 }} /> Online
                        </>
                      ) : (
                        <>
                          <i className="fa-regular fa-circle" style={{ marginRight: 4 }} /> Offline
                        </>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Motorcycle Details Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, background: '#F8FAFC', padding: 14, borderRadius: 10, marginBottom: 20, fontSize: '0.85rem', border: '1px solid #EDF2F7' }}>
                <div>
                  <div style={{ color: '#64748B', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Plate Number</div>
                  <strong>{selectedRider.motorcycleRegistration}</strong>
                </div>
                <div>
                  <div style={{ color: '#64748B', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Model & Colour</div>
                  <strong>{selectedRider.motorcycleModel} ({selectedRider.motorcycleColour})</strong>
                </div>
                <div>
                  <div style={{ color: '#64748B', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Operating Area</div>
                  <strong>{selectedRider.operatingArea}</strong>
                </div>
                <div>
                  <div style={{ color: '#64748B', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Completed Rides</div>
                  <strong style={{ color: '#059669' }}>{selectedRider.totalCompletedRides} rides</strong>
                </div>
                <div>
                  <div style={{ color: '#64748B', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Referred By</div>
                  <strong>{selectedRider.referredBy || '—'}</strong>
                </div>
              </div>

              {/* Verification Notes */}
              {selectedRider.verificationNotes && (
                <div style={{ marginBottom: 16, padding: 12, borderRadius: 10, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.85rem' }}>
                  <strong>Verification Notes:</strong> {selectedRider.verificationNotes}
                </div>
              )}

              {/* Submitted Documents Section */}
              <div style={{ marginBottom: 20 }}>
                <h4 style={{ fontSize: '0.95rem', margin: '0 0 10px 0', color: 'var(--color-dark-navy)' }}>
                  <i className="fa-solid fa-file-shield" style={{ color: 'var(--color-primary)', marginRight: 8 }} />
                  <span>Sensitive Verification Documents (Private Bucket)</span>
                </h4>

                {loadingModalData ? (
                  <p style={{ fontSize: '0.85rem', color: '#64748B' }}>
                    Generating signed document access tokens...
                  </p>
                ) : riderDocs.length === 0 ? (
                  <p style={{ fontSize: '0.85rem', color: '#64748B' }}>
                    No documents yet.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {riderDocs.map((doc) => (
                      <div
                        key={doc.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '10px 14px',
                          borderRadius: 8,
                          border: '1px solid #E2E8F0',
                          fontSize: '0.85rem',
                          background: '#FAFCFF'
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, textTransform: 'capitalize' }}>
                            {doc.documentType.replace(/_/g, ' ')}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
                            {doc.fileName} ({Math.round(doc.fileSizeBytes / 1024)} KB)
                          </div>
                        </div>

                        {doc.documentUrl ? (
                          <a
                            href={doc.documentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="admin-action-btn primary"
                            style={{ textDecoration: 'none' }}
                          >
                            View Document <i className="fa-solid fa-arrow-up-right-from-square" style={{ marginLeft: 4 }} />
                          </a>
                        ) : (
                          <span style={{ fontSize: '0.75rem', color: '#94A3B8' }}>
                            Signed URL expired
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Customer Ratings & Review Comments Section */}
              <div style={{ marginBottom: 20 }}>
                <h4 style={{ fontSize: '0.95rem', margin: '0 0 10px 0', color: 'var(--color-dark-navy)' }}>
                  <i className="fa-solid fa-star" style={{ color: '#D97706', marginRight: 8 }} />
                  <span>Customer Ratings &amp; Review Comments ({riderRatings.length})</span>
                </h4>

                {riderRatings.length === 0 ? (
                  <p style={{ fontSize: '0.85rem', color: '#64748B' }}>
                    No ratings yet.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {riderRatings.map((rt) => (
                      <div
                        key={rt.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 10,
                          border: '1px solid #E2E8F0',
                          background: '#FAFCFF',
                          fontSize: '0.83rem'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                          <span
                            style={{
                              fontWeight: 800,
                              color: rt.rating >= 4 ? '#065F46' : rt.rating === 3 ? '#B45309' : '#991B1B'
                            }}
                          >
                            {'★'.repeat(rt.rating)}
                            {'☆'.repeat(Math.max(0, 5 - rt.rating))} ({rt.rating}/5)
                          </span>
                          <span style={{ fontSize: '0.74rem', color: '#64748B' }}>
                            Order <strong>{rt.orderReference}</strong> &bull; Customer: {rt.customerPhone} &bull;{' '}
                            {new Date(rt.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        <div style={{ color: '#0F172A', fontWeight: rt.reviewNote ? 600 : 400 }}>
                          {rt.reviewNote ? `“${rt.reviewNote}”` : <span style={{ color: '#94A3B8', fontStyle: 'italic' }}>No written comment</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Trips Section */}
              <div>
                <h4 style={{ fontSize: '0.95rem', margin: '0 0 10px 0', color: 'var(--color-dark-navy)' }}>
                  <i className="fa-solid fa-motorcycle" style={{ color: 'var(--color-primary)', marginRight: 8 }} />
                  <span>Recent Fulfilled Trips</span>
                </h4>

                {riderTrips.length === 0 ? (
                  <p style={{ fontSize: '0.85rem', color: '#64748B' }}>
                    No trips completed by this rider yet.
                  </p>
                ) : (
                  <div className="admin-table-wrap">
                    <table className="admin-table" style={{ fontSize: '0.8rem' }}>
                      <thead>
                        <tr>
                          <th>Ref</th>
                          <th>Status</th>
                          <th>Accepted</th>
                          <th>Completed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {riderTrips.map((t) => (
                          <tr key={t.id}>
                            <td style={{ fontWeight: 700, color: 'var(--color-primary)' }}>{t.orderReference}</td>
                            <td>
                              <span className={`status-badge ${t.status}`}>{t.status}</span>
                            </td>
                            <td>{t.acceptedAt ? new Date(t.acceptedAt).toLocaleDateString() : '—'}</td>
                            <td>{t.completedAt ? new Date(t.completedAt).toLocaleDateString() : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            <div className="admin-modal-footer">
              <button
                type="button"
                className="admin-action-btn"
                onClick={() =>
                  handleOpenPasswordReset({
                    riderId: selectedRider.id,
                    name: selectedRider.fullName,
                    phone: selectedRider.phoneNumber
                  })
                }
              >
                <i className="fa-solid fa-key" /> Reset Password
              </button>
              <button
                type="button"
                className="admin-action-btn"
                onClick={() => setSelectedRider(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          ADMIN-ASSISTED PASSWORD RESET MODAL
      ===================================================================== */}
      {resetTarget && (
        <div className="admin-modal-overlay" onClick={handleClosePasswordReset} style={{ zIndex: 1100 }}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">Reset Password: {resetTarget.name}</h3>
              <button
                type="button"
                className="admin-modal-close"
                onClick={handleClosePasswordReset}
                aria-label="Close"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            {resetCompletedPassword ? (
              <>
                <div className="admin-modal-body">
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: '#ECFDF5',
                      border: '1px solid #A7F3D0',
                      color: '#065F46',
                      fontSize: '0.86rem',
                      marginBottom: 14
                    }}
                  >
                    ✅ Password reset. {resetTarget.name} has been signed out of all devices and will be asked to
                    choose a new password when they sign in.
                  </div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>
                    Temporary password
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      marginTop: 6,
                      padding: '10px 14px',
                      borderRadius: 10,
                      background: '#F8FAFC',
                      border: '1px solid #CBD5E1'
                    }}
                  >
                    <span style={{ fontFamily: 'monospace', fontSize: '1.3rem', fontWeight: 800, letterSpacing: '0.08em', flex: 1 }}>
                      {resetCompletedPassword}
                    </span>
                    <button
                      type="button"
                      className={`admin-copy-pill ${copiedTempPassword ? 'copied' : ''}`}
                      onClick={() => {
                        navigator.clipboard?.writeText(resetCompletedPassword);
                        setCopiedTempPassword(true);
                        setTimeout(() => setCopiedTempPassword(false), 2000);
                      }}
                    >
                      {copiedTempPassword ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p style={{ fontSize: '0.8rem', color: '#475569', marginTop: 10, lineHeight: 1.5 }}>
                    Tell the rider this password on the call, or send it to their registered number only.
                  </p>
                </div>
                <div className="admin-modal-footer">
                  <a
                    href={`https://wa.me/${toWhatsAppNumber(resetTarget.phone)}?text=${encodeURIComponent(
                      `Hello ${resetTarget.name}, your Meyourm rider temporary password is: ${resetCompletedPassword}\nSign in and you will be asked to set a new password.`
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="admin-action-btn success"
                    style={{ textDecoration: 'none' }}
                  >
                    <i className="fa-brands fa-whatsapp" /> Send via WhatsApp
                  </a>
                  <button type="button" className="admin-action-btn primary" onClick={handleClosePasswordReset}>
                    Done
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="admin-modal-body">
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: '#FFFBEB',
                      border: '1px solid #FDE68A',
                      fontSize: '0.84rem',
                      color: '#78350F',
                      marginBottom: 14,
                      lineHeight: 1.5
                    }}
                  >
                    <strong>Verify first.</strong> Call <strong>{resetTarget.phone}</strong> (the number this rider registered
                    with) and confirm you're speaking to {resetTarget.name}. Don't reset for a different number.
                    <div style={{ marginTop: 8 }}>
                      <a href={`tel:${resetTarget.phone}`} className="admin-action-btn" style={{ textDecoration: 'none' }}>
                        <i className="fa-solid fa-phone" style={{ color: '#059669' }} /> Call {resetTarget.phone}
                      </a>
                    </div>
                  </div>

                  <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '0.85rem', marginBottom: 14, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={identityConfirmed}
                      onChange={(e) => {
                        setIdentityConfirmed(e.target.checked);
                        if (resetError) setResetError(null);
                      }}
                      style={{ marginTop: 3 }}
                    />
                    <span>I called the registered number and confirmed this is the rider.</span>
                  </label>

                  <div className="admin-form-group">
                    <label className="admin-form-label" htmlFor="temp-password-input">
                      Temporary password
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        id="temp-password-input"
                        type="text"
                        value={tempPassword}
                        onChange={(e) => {
                          setTempPassword(e.target.value);
                          if (resetError) setResetError(null);
                        }}
                        style={{
                          flex: 1,
                          padding: '9px 12px',
                          borderRadius: 8,
                          border: '1px solid #CBD5E1',
                          fontFamily: 'monospace',
                          fontSize: '1rem',
                          letterSpacing: '0.06em'
                        }}
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        className="admin-action-btn"
                        onClick={() => setTempPassword(generateTemporaryPassword())}
                        title="Generate a new temporary password"
                      >
                        <i className="fa-solid fa-rotate" />
                      </button>
                    </div>
                  </div>

                  {resetError && (
                    <div
                      role="alert"
                      style={{
                        marginTop: 10,
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: '#FEF2F2',
                        border: '1px solid #FECACA',
                        color: '#991B1B',
                        fontSize: '0.82rem'
                      }}
                    >
                      {resetError}
                    </div>
                  )}
                </div>
                <div className="admin-modal-footer">
                  <button type="button" className="admin-action-btn" onClick={handleClosePasswordReset}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="admin-action-btn danger"
                    disabled={resettingPassword || !identityConfirmed}
                    onClick={handleConfirmPasswordReset}
                  >
                    {resettingPassword ? 'Resetting...' : 'Reset Password'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
