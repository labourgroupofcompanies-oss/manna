import React, { useEffect, useState, useCallback, useRef } from 'react';
import { adminService, pushNotificationService } from '../../services';
import { Link, useRouter } from '../../router';
import type {
  AdminOverviewStats,
  Order,
  RiderWithStats,
  Dispute,
  CustomerRecord,
  ManualTopupRequestRecord,
  AdminForwardedMomoReceipt,
  OrderRatingRecord
} from '../../types';
import './AdminPages.css';

export const AdminOverviewPage: React.FC = () => {
  const { navigate } = useRouter();
  const [metrics, setMetrics] = useState<AdminOverviewStats | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [recentRiders, setRecentRiders] = useState<RiderWithStats[]>([]);
  const [recentDisputes, setRecentDisputes] = useState<Dispute[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [depositRecords, setDepositRecords] = useState<ManualTopupRequestRecord[]>([]);
  const [forwardedReceipts, setForwardedReceipts] = useState<AdminForwardedMomoReceipt[]>([]);
  const [ratings, setRatings] = useState<OrderRatingRecord[]>([]);
  const [forwardedSmsInput, setForwardedSmsInput] = useState('');
  const [savingForwardedSms, setSavingForwardedSms] = useState(false);
  const [smsCompareFeedback, setSmsCompareFeedback] = useState<string | null>(null);
  const [showPhoneWebhookGuide, setShowPhoneWebhookGuide] = useState(false);
  const [reviewingTopupId, setReviewingTopupId] = useState<string | null>(null);
  const [verifiedAmounts, setVerifiedAmounts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const depositSectionRef = useRef<HTMLDivElement | null>(null);
  const ratingsSectionRef = useRef<HTMLDivElement | null>(null);

  // Customer Numbers Modal
  const [showCustomersModal, setShowCustomersModal] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    try {
      const [stats, ordersData, ridersData, disputesData, customersData, topupsData, smsReceiptsData, ratingsData] =
        await Promise.all([
          adminService.getAdminMetrics(),
          adminService.getTrips({ page: 1, pageSize: 6 }),
          adminService.getAllRiders(),
          adminService.getAllDisputes({ status: 'all' }),
          adminService.getAllCustomers(),
          adminService.getAllManualTopups(30),
          adminService.getForwardedMomoReceipts(),
          adminService.getAllOrderRatings()
        ]);

      setMetrics(stats);
      setRecentOrders(ordersData.trips);
      setRecentRiders(ridersData.slice(0, 5));
      setRecentDisputes(disputesData.slice(0, 5));
      setCustomers(customersData);
      setDepositRecords(topupsData);
      setForwardedReceipts(smsReceiptsData);
      setRatings(ratingsData);

      // Automatically pre-fill Actual SMS Amount box whenever a forwarded MoMo SMS matches a rider's TxID!
      const receiptMap = new Map<string, number>();
      for (const r of smsReceiptsData) {
        receiptMap.set(r.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), r.smsAmount);
      }
      setVerifiedAmounts((prev) => {
        const next = { ...prev };
        for (const req of topupsData) {
          const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          const matchedAmt = receiptMap.get(cleanTx);
          if (matchedAmt != null) {
            next[req.id] = String(matchedAmt);
          }
        }
        return next;
      });
    } catch (err: unknown) {
      const e = err as Error;
      setError(e.message || 'Failed to load dashboard metrics.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Auto-refresh dashboard metrics & notification records when a realtime notification arrives
  useEffect(() => {
    const unsubscribe = pushNotificationService.subscribe(() => {
      loadData(true);
    });
    return unsubscribe;
  }, [loadData]);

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
        await loadData(true);
      } else {
        alert(res.error || 'Could not update deposit request.');
      }
    } finally {
      setReviewingTopupId(null);
    }
  };

  const handleCopyPhone = (phone: string) => {
    navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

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
      await loadData(true);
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

  // Lookup map: normalized Transaction ID -> Admin's Forwarded MoMo SMS Receipt
  const forwardedSmsMap = new Map<string, AdminForwardedMomoReceipt>();
  for (const r of forwardedReceipts) {
    forwardedSmsMap.set(r.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), r);
  }

  const handleAutoApproveExactMatches = async () => {
    const exactMatches = depositRecords.filter((req) => {
      if (req.status !== 'pending') return false;
      const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const smsRec = forwardedSmsMap.get(cleanTx);
      return smsRec != null && Math.abs(smsRec.smsAmount - req.amount) < 0.01;
    });
    if (exactMatches.length === 0) return;

    for (const req of exactMatches) {
      await adminService.reviewManualTopup(req.id, 'approved', 'Auto-verified via forwarded MoMo SMS match', req.amount);
    }
    await loadData(true);
    setSmsCompareFeedback(`✅ Auto-approved and credited ${exactMatches.length} exact MoMo SMS match(es)!`);
  };

  const filteredCustomers = customers.filter((c) =>
    c.customerPhone.toLowerCase().includes(customerSearch.trim().toLowerCase())
  );

  if (loading) {
    return (
      <div className="admin-empty-state">
        <div className="admin-spinner" style={{ margin: '0 auto 16px' }} />
        <div className="admin-empty-title">Loading Operations Data</div>
        <p className="admin-empty-desc">Connecting to Okada Book database and aggregating live telemetry...</p>
      </div>
    );
  }

  const onlineCount = metrics?.onlineRiders ?? 0;
  const pendingTrips = metrics?.pendingOrders ?? 0;
  const pendingVerificationCount = metrics?.pendingRiders ?? 0;
  const openDisputesCount = metrics?.openDisputes ?? 0;

  // Deposit requests & unique riders who requested deposit
  const pendingDepositRecords = depositRecords.filter((d) => d.status === 'pending');
  const approvedDepositRecords = depositRecords.filter((d) => d.status === 'approved');
  const pendingDepositCount = metrics?.pendingDepositRequests ?? pendingDepositRecords.length;
  const totalDepositRequestsCount = metrics?.totalDepositRequests ?? depositRecords.length;
  const uniqueDepositRidersFromList = new Set(depositRecords.map((d) => d.riderId).filter(Boolean)).size;
  const depositRidersCount =
    metrics?.depositRidersCount && metrics.depositRidersCount > 0
      ? metrics.depositRidersCount
      : uniqueDepositRidersFromList;
  const pendingDepositRidersCount =
    metrics?.pendingDepositRidersCount ??
    new Set(pendingDepositRecords.map((d) => d.riderId).filter(Boolean)).size;

  const scrollToDepositRecords = () => {
    if (depositSectionRef.current) {
      depositSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      navigate('/portal/riders');
    }
  };

  return (
    <div>
      {/* Human Welcome & Operations Status Hero */}
      <div className="admin-welcome-banner">
        <div className="admin-welcome-left">
          <div className="admin-welcome-avatar" role="img" aria-label="Motorcycle">
            <i className="fa-solid fa-motorcycle" />
          </div>
          <div>
            <h2 className="admin-welcome-greeting">Akwaaba, Operations Chief! 👋</h2>
            <div className="admin-welcome-subtext">
              {onlineCount > 0 ? (
                <span>
                  🟢 <strong>{onlineCount} riders online</strong> across Kadjebi • {pendingTrips} trip{pendingTrips !== 1 ? 's' : ''} waiting
                  {pendingDepositCount > 0 ? ` • 💰 ${pendingDepositCount} deposit request${pendingDepositCount !== 1 ? 's' : ''} pending` : ''}
                </span>
              ) : (
                <span>
                  ⚠️ No riders currently online • {pendingTrips} pending order{pendingTrips !== 1 ? 's' : ''}
                  {pendingDepositCount > 0 ? ` • 💰 ${pendingDepositCount} deposit request${pendingDepositCount !== 1 ? 's' : ''} pending` : ''}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="admin-welcome-actions">
          <button
            type="button"
            className="admin-action-btn primary"
            onClick={() => loadData(true)}
            disabled={refreshing}
          >
            <i className={`fa-solid fa-arrows-rotate ${refreshing ? 'fa-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh Live Data'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div style={{ padding: '14px 16px', borderRadius: 12, background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', marginBottom: 20, fontSize: '0.875rem' }}>
          <strong>Error loading metrics:</strong> {error}
        </div>
      )}

      {/* Quick Action Chips Bar (Thumb-friendly on mobile) */}
      <div className="admin-quick-actions-bar" aria-label="Quick Actions">
        <button
          type="button"
          className="admin-quick-action-pill highlight"
          onClick={() => setShowCustomersModal(true)}
        >
          <i className="fa-solid fa-users" />
          <span>Registered Contacts</span>
          <span className="admin-action-counter">{metrics?.totalCustomers ?? customers.length}</span>
        </button>

        <Link href="/portal/verification" className="admin-quick-action-pill">
          <i className="fa-solid fa-shield-halved" />
          <span>Pending Verifications</span>
          {pendingVerificationCount > 0 && (
            <span className="admin-action-counter alert">{pendingVerificationCount}</span>
          )}
        </Link>

        <button
          type="button"
          className="admin-quick-action-pill"
          onClick={scrollToDepositRecords}
        >
          <i className="fa-solid fa-money-bill-transfer" />
          <span>Rider Deposit Requests</span>
          <span className={`admin-action-counter ${pendingDepositCount > 0 ? 'alert' : ''}`}>
            {depositRidersCount}
          </span>
        </button>

        <button
          type="button"
          className="admin-quick-action-pill"
          onClick={() => ratingsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          <i className="fa-solid fa-star" style={{ color: '#D97706' }} />
          <span>Ratings &amp; Comments</span>
          <span className="admin-action-counter">{ratings.length}</span>
        </button>

        <Link href="/portal/disputes" className="admin-quick-action-pill">
          <i className="fa-solid fa-scale-balanced" />
          <span>Open Disputes</span>
          {openDisputesCount > 0 && (
            <span className="admin-action-counter alert">{openDisputesCount}</span>
          )}
        </Link>

        <Link href="/portal/trips" className="admin-quick-action-pill">
          <i className="fa-solid fa-route" />
          <span>Trips Feed</span>
        </Link>

        <Link href="/portal/riders" className="admin-quick-action-pill">
          <i className="fa-solid fa-motorcycle" />
          <span>Rider Fleet &amp; MoMo Top-Ups</span>
        </Link>
      </div>

      {/* Requested 4 Live Operations Cards + Existing Dashboard KPI Cards */}
      <div className="admin-grid-metrics">
        {/* 1. TOTAL ONLINE RIDERS */}
        <div
          className="admin-metric-card accent-green interactive"
          onClick={() => navigate('/portal/riders')}
          title="Click to view online riders in Rider Fleet"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Total Online Riders</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-motorcycle" style={{ color: '#059669' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: '#059669' }}>
            {onlineCount}
            <span style={{ fontSize: '0.9rem', fontWeight: 600, color: '#64748B', marginLeft: 4 }}>
              / {metrics?.totalRiders ?? 0}
            </span>
          </div>
          <span className="admin-metric-subtext">
            {metrics?.offlineRiders ?? 0} offline &bull; Active on duty now
          </span>
        </div>

        {/* 2. PENDING ORDERS */}
        <div
          className="admin-metric-card accent-amber interactive"
          onClick={() => navigate('/portal/trips')}
          title="Click to inspect pending customer orders"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Pending Orders</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-clock" style={{ color: '#D97706' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: pendingTrips > 0 ? '#D97706' : 'var(--color-dark-navy)' }}>
            {pendingTrips}
          </div>
          <span className="admin-metric-subtext">
            Awaiting rider acceptance &bull; {metrics?.acceptedOrders ?? 0} active
          </span>
        </div>

        {/* 3. PENDING VERIFIED RIDERS */}
        <div
          className="admin-metric-card accent-amber interactive"
          onClick={() => navigate('/portal/verification')}
          title="Click to review riders awaiting verification"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Pending Verified Riders</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-id-card" style={{ color: '#D97706' }} />
            </span>
          </div>
          <div
            className="admin-metric-value"
            style={{ color: pendingVerificationCount > 0 ? '#D97706' : 'var(--color-dark-navy)' }}
          >
            {pendingVerificationCount}
          </div>
          <span className="admin-metric-subtext">
            {metrics?.verifiedRiders ?? 0} approved &bull; Tap to verify &rarr;
          </span>
        </div>

        {/* 4. INDICATION OF TOTAL NUMBER OF RIDERS WHO REQUESTED FOR DEPOSIT */}
        <div
          className="admin-metric-card accent-amber interactive"
          onClick={scrollToDepositRecords}
          style={
            pendingDepositCount > 0
              ? { border: '1.5px solid #D97706', backgroundColor: '#FFFBEB' }
              : undefined
          }
          title="Click to view rider deposit requests and Payment ID notification records"
        >
          <div className="admin-metric-header">
            <span
              className="admin-metric-label"
              style={pendingDepositCount > 0 ? { color: '#B45309', fontWeight: 800 } : undefined}
            >
              Riders Deposit Requests
            </span>
            <span className="admin-metric-icon">
              <i
                className="fa-solid fa-money-bill-transfer"
                style={{ color: pendingDepositCount > 0 ? '#D97706' : 'var(--color-primary)' }}
              />
            </span>
          </div>
          <div
            className="admin-metric-value"
            style={{ color: pendingDepositCount > 0 ? '#D97706' : 'var(--color-dark-navy)' }}
          >
            {depositRidersCount}
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748B', marginLeft: 6 }}>
              rider{depositRidersCount !== 1 ? 's' : ''} ({totalDepositRequestsCount} req{totalDepositRequestsCount !== 1 ? 's' : ''})
            </span>
          </div>
          <span className="admin-metric-subtext">
            <strong style={{ color: pendingDepositCount > 0 ? '#B45309' : '#059669' }}>
              {pendingDepositCount} pending ({pendingDepositRidersCount} rider{pendingDepositRidersCount !== 1 ? 's' : ''})
            </strong>{' '}
            &bull; {approvedDepositRecords.length} approved
          </span>
        </div>

        {/* 5. EXISTING CARD: TOTAL TRIPS */}
        <div className="admin-metric-card accent-blue">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Total Trips</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-route" />
            </span>
          </div>
          <div className="admin-metric-value">{metrics?.totalOrders ?? 0}</div>
          <span className="admin-metric-subtext">
            {metrics?.pendingOrders ?? 0} pending &bull; {metrics?.acceptedOrders ?? 0} active &bull; {metrics?.completedOrders ?? 0} done
          </span>
        </div>

        {/* 6. EXISTING CARD: VERIFIED / REGISTERED RIDERS */}
        <div
          className="admin-metric-card accent-blue interactive"
          onClick={() => navigate('/portal/riders')}
          title="Click to manage rider fleet"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Verified Riders</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-shield-halved" style={{ color: 'var(--color-primary)' }} />
            </span>
          </div>
          <div className="admin-metric-value">
            {metrics?.verifiedRiders ?? 0}
            <span style={{ fontSize: '0.9rem', fontWeight: 600, color: '#64748B', marginLeft: 4 }}>
              / {metrics?.totalRiders ?? 0}
            </span>
          </div>
          <span className="admin-metric-subtext">
            {metrics?.suspendedRiders ?? 0} suspended &bull; Fleet directory &rarr;
          </span>
        </div>

        {/* 7. EXISTING CARD: CLICKABLE REGISTERED CUSTOMERS CARD */}
        <div
          className="admin-metric-card accent-blue interactive"
          onClick={() => setShowCustomersModal(true)}
          style={{
            cursor: 'pointer',
            border: '1.5px solid var(--color-primary)',
            backgroundColor: '#F8FAFF'
          }}
          title="Click to view all registered customer phone numbers"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label" style={{ color: 'var(--color-primary)', fontWeight: 700 }}>
              Registered Customers
            </span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-users" style={{ color: 'var(--color-primary)' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: 'var(--color-primary)' }}>
            {metrics?.totalCustomers ?? customers.length}
          </div>
          <span className="admin-metric-subtext" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
            Tap to view contacts &rarr;
          </span>
        </div>

        {/* 8. EXISTING CARD: OPEN DISPUTES */}
        <div className="admin-metric-card accent-red">
          <div className="admin-metric-header">
            <span className="admin-metric-label">Open Disputes</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-scale-balanced" />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: openDisputesCount > 0 ? '#DC2626' : 'var(--color-dark-navy)' }}>
            {openDisputesCount}
          </div>
          <span className="admin-metric-subtext">
            {metrics?.cancelledOrders ?? 0} cancelled trips overall
          </span>
        </div>
      </div>

      {/* Payment ID & Deposit Notification Records Section on Dashboard */}
      <div className="admin-card" ref={depositSectionRef}>
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-bell" style={{ color: pendingDepositCount > 0 ? '#D97706' : 'var(--color-primary)' }} />
              <span>Rider Deposit &amp; Payment ID Notification Records ({depositRecords.length})</span>
              {pendingDepositCount > 0 && (
                <span className="status-badge pending" style={{ marginLeft: 6 }}>
                  {pendingDepositCount} Pending Approval
                </span>
              )}
            </h2>
            <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
              Live notification records created whenever a rider sends a MoMo Payment / Transaction ID for deposit ({depositRidersCount} rider{depositRidersCount !== 1 ? 's' : ''} total)
            </div>
          </div>
          <Link href="/portal/riders" className="admin-action-btn primary">
            MoMo Settings &amp; Fleet →
          </Link>
        </div>

        <div className="admin-card-body" style={{ padding: 16 }}>
          {/* Forward / Paste Admin MoMo SMS Box for Automatic Transaction ID & Amount Comparison */}
          <form
            onSubmit={handleForwardMomoSms}
            style={{
              background: '#F8FAFF',
              border: '1.5px solid #BFDBFE',
              borderRadius: 12,
              padding: 14,
              marginBottom: 16
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              <div style={{ fontWeight: 800, fontSize: '0.86rem', color: '#1E3A8A' }}>
                <i className="fa-solid fa-mobile-screen-button" style={{ marginRight: 6 }} />
                📲 Forward / Paste Your MoMo SMS Transaction Here for Automatic TxID &amp; Amount Comparison
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: '0.74rem', color: '#475569', fontWeight: 600 }}>
                  {forwardedReceipts.length} SMS Receipt{forwardedReceipts.length !== 1 ? 's' : ''} Stored
                </span>
                <button
                  type="button"
                  className="admin-action-btn"
                  style={{ padding: '3px 9px', fontSize: '0.72rem', minHeight: 28 }}
                  onClick={() => setShowPhoneWebhookGuide((prev) => !prev)}
                >
                  <i className="fa-solid fa-link" style={{ marginRight: 4 }} />
                  {showPhoneWebhookGuide ? 'Hide Phone Auto-Forward Setup' : 'Auto-Forward from Phone Setup'}
                </button>
              </div>
            </div>

            {showPhoneWebhookGuide && (
              <div
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #93C5FD',
                  borderRadius: 10,
                  padding: '10px 12px',
                  marginBottom: 10,
                  fontSize: '0.78rem',
                  color: '#1E293B',
                  lineHeight: 1.45
                }}
              >
                <div style={{ fontWeight: 800, color: '#1E3A8A', marginBottom: 4 }}>
                  🤖 How to Auto-Forward MoMo SMS from Your Android Phone Automatically:
                </div>
                <ol style={{ margin: '0 0 8px 18px', padding: 0 }}>
                  <li>
                    Install any free <strong>SMS Forwarder (Incoming SMS to Webhook)</strong> app on the Android phone that receives MoMo payments.
                  </li>
                  <li>
                    Create a rule for sender <strong>MobileMoney</strong> / <strong>MTN MoMo</strong> / <strong>Telecel</strong> containing <code>Transaction ID</code>.
                  </li>
                  <li>
                    Set Webhook Method to <strong>POST</strong> and URL to:
                    <div style={{ marginTop: 3, marginBottom: 4 }}>
                      <code style={{ background: '#F1F5F9', padding: '2px 6px', borderRadius: 4, wordBreak: 'break-all', fontWeight: 700 }}>
                        {`${import.meta.env.VITE_SUPABASE_URL || 'https://YOUR_PROJECT.supabase.co'}/rest/v1/rpc/ingest_forwarded_momo_sms`}
                      </code>
                    </div>
                  </li>
                  <li>
                    Add Headers:
                    <div style={{ marginTop: 2, marginBottom: 4 }}>
                      <code style={{ background: '#F1F5F9', padding: '2px 6px', borderRadius: 4, display: 'inline-block' }}>
                        Content-Type: application/json
                      </code>{' '}
                      and{' '}
                      <code style={{ background: '#F1F5F9', padding: '2px 6px', borderRadius: 4, display: 'inline-block', wordBreak: 'break-all' }}>
                        apikey: {import.meta.env.VITE_SUPABASE_ANON_KEY || 'YOUR_SUPABASE_ANON_KEY'}
                      </code>
                    </div>
                  </li>
                  <li>
                    Set JSON Body to: <code style={{ background: '#F1F5F9', padding: '2px 6px', borderRadius: 4 }}>{`{"p_raw_sms": "%sms%"}`}</code> (or <code style={{ background: '#F1F5F9', padding: '2px 6px', borderRadius: 4 }}>{`{"p_raw_sms": "{sms}"}`}</code>)
                  </li>
                </ol>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={forwardedSmsInput}
                onChange={(e) => setForwardedSmsInput(e.target.value)}
                placeholder='Paste MoMo SMS from your phone (e.g. "Payment received for GHS 15.00 from ... Transaction ID: 48291038472") or "TXID AMOUNT"'
                style={{
                  flex: '1 1 320px',
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: '1px solid #93C5FD',
                  fontSize: '0.83rem'
                }}
              />
              <button
                type="submit"
                className="admin-action-btn primary"
                disabled={savingForwardedSms || !forwardedSmsInput.trim()}
              >
                <i className="fa-solid fa-magnifying-glass-dollar" style={{ marginRight: 6 }} />
                {savingForwardedSms ? 'Comparing...' : 'Save & Compare TxID'}
              </button>
              {depositRecords.some((req) => {
                if (req.status !== 'pending') return false;
                const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                const smsRec = forwardedSmsMap.get(cleanTx);
                return smsRec != null && Math.abs(smsRec.smsAmount - req.amount) < 0.01;
              }) && (
                <button
                  type="button"
                  className="admin-action-btn success"
                  onClick={handleAutoApproveExactMatches}
                >
                  ⚡ Auto-Credit Exact Matches
                </button>
              )}
            </div>

            {smsCompareFeedback && (
              <div
                style={{
                  marginTop: 8,
                  padding: '7px 10px',
                  borderRadius: 8,
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  background: smsCompareFeedback.startsWith('✅') ? '#ECFDF5' : '#FEF2F2',
                  color: smsCompareFeedback.startsWith('✅') ? '#065F46' : '#991B1B',
                  border: `1px solid ${smsCompareFeedback.startsWith('✅') ? '#A7F3D0' : '#FECACA'}`
                }}
              >
                {smsCompareFeedback}
              </div>
            )}

            {forwardedReceipts.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
                {forwardedReceipts.slice(0, 6).map((sms) => (
                  <span
                    key={sms.transactionId}
                    style={{
                      fontSize: '0.72rem',
                      background: '#FFFFFF',
                      border: '1px solid #CBD5E1',
                      borderRadius: 6,
                      padding: '3px 8px',
                      fontFamily: 'monospace',
                      fontWeight: 700,
                      color: '#0F172A'
                    }}
                    title={sms.rawSms}
                  >
                    📲 {sms.transactionId}: <strong style={{ color: '#059669' }}>GH₵ {sms.smsAmount.toFixed(2)}</strong>
                  </span>
                ))}
              </div>
            )}
          </form>

          {depositRecords.length === 0 ? (
            <div style={{ fontSize: '0.84rem', color: '#64748B', padding: '8px 4px' }}>
              No payment ID deposit notification records yet. When a rider submits a MoMo Payment ID, a notification record will appear here and in the notification bell immediately.
            </div>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="admin-desktop-table-view">
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Rider</th>
                        <th>Phone</th>
                        <th>Payment ID (TxID)</th>
                        <th>Rider Claimed</th>
                        <th>MoMo SMS Comparison</th>
                        <th>Status</th>
                        <th>Submitted</th>
                        <th>Verify Actual SMS Amount &amp; Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {depositRecords.slice(0, 8).map((req) => {
                        const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                        const matchedSms = forwardedSmsMap.get(cleanTx);
                        const claimedVal = req.claimedAmount ?? req.amount;
                        const isExactMatch =
                          matchedSms != null && Math.abs(matchedSms.smsAmount - claimedVal) < 0.01;
                        const isAmountMismatch =
                          matchedSms != null && Math.abs(matchedSms.smsAmount - claimedVal) >= 0.01;

                        const verifyVal =
                          verifiedAmounts[req.id] ??
                          (matchedSms ? String(matchedSms.smsAmount) : String(req.amount));
                        const verifyNum = Number(verifyVal) || 0;
                        return (
                          <tr
                            key={req.id}
                            style={
                              isAmountMismatch && req.status === 'pending'
                                ? { backgroundColor: '#FEF2F2' }
                                : isExactMatch && req.status === 'pending'
                                ? { backgroundColor: '#F0FDF4' }
                                : undefined
                            }
                          >
                            <td style={{ fontWeight: 700 }}>{req.riderName}</td>
                            <td>
                              <button
                                type="button"
                                className="admin-copy-pill"
                                onClick={() => handleCopyPhone(req.riderPhone)}
                                title="Click to copy phone"
                              >
                                {req.riderPhone}
                                <i className={`fa-solid ${copiedPhone === req.riderPhone ? 'fa-check' : 'fa-copy'}`} />
                              </button>
                            </td>
                            <td>
                              <span
                                style={{
                                  fontFamily: 'monospace',
                                  fontWeight: 800,
                                  color: '#1E3A8A',
                                  background: '#EFF6FF',
                                  border: '1px solid #BFDBFE',
                                  padding: '3px 8px',
                                  borderRadius: 6
                                }}
                              >
                                {req.transactionId}
                              </span>
                              <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: 2 }}>
                                {req.momoNetwork}
                              </div>
                            </td>
                            <td style={{ fontWeight: 800, color: isAmountMismatch ? '#DC2626' : '#059669' }}>
                              GH₵ {claimedVal.toFixed(2)}
                              {req.status === 'approved' && req.claimedAmount && req.claimedAmount !== req.amount && (
                                <div style={{ fontSize: '0.72rem', color: '#B45309' }}>
                                  Credited: GH₵ {req.amount.toFixed(2)}
                                </div>
                              )}
                            </td>
                            <td>
                              {isExactMatch ? (
                                <span
                                  style={{
                                    display: 'inline-block',
                                    background: '#ECFDF5',
                                    color: '#065F46',
                                    border: '1px solid #A7F3D0',
                                    borderRadius: 8,
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    fontWeight: 800
                                  }}
                                >
                                  ✅ Exact Match (SMS: GH₵ {matchedSms.smsAmount.toFixed(2)})
                                </span>
                              ) : isAmountMismatch ? (
                                <div
                                  style={{
                                    background: '#FEE2E2',
                                    color: '#991B1B',
                                    border: '1.5px solid #DC2626',
                                    borderRadius: 8,
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    fontWeight: 800
                                  }}
                                >
                                  🚨 CHEAT ALERT! Your SMS is GH₵ {matchedSms.smsAmount.toFixed(2)} (Claimed GH₵ {claimedVal.toFixed(2)})
                                </div>
                              ) : (
                                <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                                  ⏳ Paste SMS above to compare
                                </span>
                              )}
                            </td>
                            <td>
                              <span className={`status-badge ${req.status === 'approved' ? 'completed' : req.status === 'rejected' ? 'cancelled' : 'pending'}`}>
                                {req.status}
                              </span>
                            </td>
                            <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                              {new Date(req.createdAt).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </td>
                            <td>
                              {req.status === 'pending' ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <div
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      background: '#FFFBEB',
                                      border: '1.5px solid #D97706',
                                      borderRadius: 8,
                                      padding: '2px 6px'
                                    }}
                                    title="Enter the exact GHS amount shown on your phone's MoMo SMS receipt for this TxID"
                                  >
                                    <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#92400E', marginRight: 4 }}>
                                      SMS GH₵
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
                                        width: 58,
                                        border: 'none',
                                        background: 'transparent',
                                        fontWeight: 800,
                                        fontSize: '0.82rem',
                                        color: '#0F172A',
                                        outline: 'none'
                                      }}
                                      aria-label="Actual MoMo SMS amount received"
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    className="admin-action-btn success"
                                    style={{ padding: '4px 10px', fontSize: '0.75rem', minHeight: 30 }}
                                    disabled={reviewingTopupId === req.id || verifyNum <= 0}
                                    onClick={() => handleReviewTopup(req.id, 'approved', verifyNum)}
                                  >
                                    {reviewingTopupId === req.id ? '...' : `Credit GH₵ ${verifyNum.toFixed(2)}`}
                                  </button>
                                  <button
                                    type="button"
                                    className="admin-action-btn danger"
                                    style={{ padding: '4px 10px', fontSize: '0.75rem', minHeight: 30 }}
                                    disabled={reviewingTopupId === req.id}
                                    onClick={() => handleReviewTopup(req.id, 'rejected', req.amount)}
                                  >
                                    Reject
                                  </button>
                                </div>
                              ) : (
                                <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                                  {req.status === 'approved' ? `Credited GH₵ ${req.amount.toFixed(2)}` : 'Rejected'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards View */}
              <div className="admin-mobile-card-list">
                {depositRecords.slice(0, 8).map((req) => {
                  const cleanTx = req.transactionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                  const matchedSms = forwardedSmsMap.get(cleanTx);
                  const claimedVal = req.claimedAmount ?? req.amount;
                  const isExactMatch =
                    matchedSms != null && Math.abs(matchedSms.smsAmount - claimedVal) < 0.01;
                  const isAmountMismatch =
                    matchedSms != null && Math.abs(matchedSms.smsAmount - claimedVal) >= 0.01;
                  const verifyVal =
                    verifiedAmounts[req.id] ??
                    (matchedSms ? String(matchedSms.smsAmount) : String(req.amount));

                  return (
                    <div key={req.id} className="admin-mobile-card">
                      <div className="admin-mcard-top">
                        <span className="admin-mcard-title">{req.riderName}</span>
                        <span className={`status-badge ${req.status === 'approved' ? 'completed' : req.status === 'rejected' ? 'cancelled' : 'pending'}`}>
                          {req.status}
                        </span>
                      </div>
                      <div className="admin-mcard-body">
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Payment ID (TxID):</span>
                          <span
                            className="admin-mcard-value"
                            style={{ fontFamily: 'monospace', fontWeight: 800, color: '#1E3A8A' }}
                          >
                            {req.transactionId}
                          </span>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Rider Claimed:</span>
                          <span className="admin-mcard-value" style={{ color: isAmountMismatch ? '#DC2626' : '#059669', fontWeight: 800 }}>
                            GH₵ {claimedVal.toFixed(2)} ({req.momoNetwork})
                          </span>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">SMS Comparison:</span>
                          <span className="admin-mcard-value" style={{ fontWeight: 800 }}>
                            {isExactMatch ? (
                              <span style={{ color: '#059669' }}>✅ Exact Match (GH₵ {matchedSms.smsAmount.toFixed(2)})</span>
                            ) : isAmountMismatch ? (
                              <span style={{ color: '#DC2626' }}>
                                🚨 CHEAT! SMS is GH₵ {matchedSms.smsAmount.toFixed(2)}
                              </span>
                            ) : (
                              <span style={{ color: '#64748B' }}>⏳ Paste SMS to compare</span>
                            )}
                          </span>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Rider Phone:</span>
                          <button
                            type="button"
                            className="admin-copy-pill"
                            onClick={() => handleCopyPhone(req.riderPhone)}
                          >
                            {req.riderPhone}
                            <i className={`fa-solid ${copiedPhone === req.riderPhone ? 'fa-check' : 'fa-copy'}`} />
                          </button>
                        </div>
                      </div>
                      {req.status === 'pending' && (
                        <div className="admin-mcard-actions" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              background: '#FFFBEB',
                              border: '1.5px solid #D97706',
                              borderRadius: 8,
                              padding: '6px 10px'
                            }}
                          >
                            <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#92400E' }}>
                              Actual MoMo SMS Amount (GH₵):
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
                                width: 76,
                                padding: '4px 6px',
                                borderRadius: 6,
                                border: '1px solid #D97706',
                                fontWeight: 800,
                                fontSize: '0.88rem',
                                textAlign: 'right'
                              }}
                              aria-label="Actual MoMo SMS amount received"
                            />
                          </div>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              type="button"
                              className="admin-action-btn success"
                              style={{ flex: 1 }}
                              disabled={reviewingTopupId === req.id}
                              onClick={() => handleReviewTopup(req.id, 'approved', Number(verifyVal) || req.amount)}
                            >
                              {reviewingTopupId === req.id
                                ? '...'
                                : `Credit GH₵ ${(Number(verifyVal) || 0).toFixed(2)}`}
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
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Customer Ratings & Review Comments Section on Dashboard */}
      <div className="admin-card" ref={ratingsSectionRef}>
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-star" style={{ color: '#D97706' }} />
              <span>All Customer Ratings &amp; Review Comments ({ratings.length})</span>
            </h2>
            <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
              Every star rating (1–5) and customer feedback comment submitted after completed rides
            </div>
          </div>
          <Link href="/portal/riders" className="admin-action-btn">
            View Rider Averages →
          </Link>
        </div>

        <div className="admin-card-body" style={{ padding: 16 }}>
          {ratings.length === 0 ? (
            <div style={{ fontSize: '0.84rem', color: '#64748B', padding: '8px 4px' }}>
              No customer ratings or review comments submitted yet. When passengers rate a completed trip, their star rating and comment will appear here.
            </div>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="admin-desktop-table-view">
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Rating</th>
                        <th>Customer Comment / Review</th>
                        <th>Rider Rated</th>
                        <th>Order Ref</th>
                        <th>Customer Phone</th>
                        <th>Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ratings.slice(0, 15).map((rt) => (
                        <tr key={rt.id}>
                          <td>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontWeight: 800,
                                fontSize: '0.84rem',
                                color: rt.rating >= 4 ? '#065F46' : rt.rating === 3 ? '#B45309' : '#991B1B',
                                background: rt.rating >= 4 ? '#ECFDF5' : rt.rating === 3 ? '#FEF3C7' : '#FEF2F2',
                                border: `1px solid ${rt.rating >= 4 ? '#A7F3D0' : rt.rating === 3 ? '#FDE68A' : '#FECACA'}`,
                                padding: '3px 9px',
                                borderRadius: 999
                              }}
                            >
                              {'★'.repeat(rt.rating)}
                              {'☆'.repeat(Math.max(0, 5 - rt.rating))} ({rt.rating}/5)
                            </span>
                          </td>
                          <td style={{ maxWidth: 340 }}>
                            {rt.reviewNote ? (
                              <span style={{ fontWeight: 600, color: '#0F172A' }}>
                                &ldquo;{rt.reviewNote}&rdquo;
                              </span>
                            ) : (
                              <span style={{ color: '#94A3B8', fontStyle: 'italic' }}>No written comment</span>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700 }}>{rt.riderName}</div>
                            {rt.riderPhone && (
                              <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{rt.riderPhone}</div>
                            )}
                          </td>
                          <td style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--color-primary)' }}>
                            {rt.orderReference}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="admin-copy-pill"
                              onClick={() => handleCopyPhone(rt.customerPhone)}
                            >
                              {rt.customerPhone}
                              <i className={`fa-solid ${copiedPhone === rt.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                            </button>
                          </td>
                          <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                            {new Date(rt.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards View */}
              <div className="admin-mobile-card-list">
                {ratings.slice(0, 15).map((rt) => (
                  <div key={rt.id} className="admin-mobile-card">
                    <div className="admin-mcard-top">
                      <span className="admin-mcard-title">{rt.riderName}</span>
                      <span
                        style={{
                          fontWeight: 800,
                          fontSize: '0.82rem',
                          color: rt.rating >= 4 ? '#065F46' : rt.rating === 3 ? '#B45309' : '#991B1B',
                          background: rt.rating >= 4 ? '#ECFDF5' : rt.rating === 3 ? '#FEF3C7' : '#FEF2F2',
                          padding: '2px 8px',
                          borderRadius: 999
                        }}
                      >
                        {'★'.repeat(rt.rating)} ({rt.rating}/5)
                      </span>
                    </div>
                    <div className="admin-mcard-body">
                      <div style={{ fontWeight: 600, color: '#0F172A', marginBottom: 4 }}>
                        {rt.reviewNote ? `“${rt.reviewNote}”` : 'No written comment'}
                      </div>
                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Order Ref:</span>
                        <span className="admin-mcard-value" style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                          {rt.orderReference}
                        </span>
                      </div>
                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Customer:</span>
                        <button
                          type="button"
                          className="admin-copy-pill"
                          onClick={() => handleCopyPhone(rt.customerPhone)}
                        >
                          {rt.customerPhone}
                          <i className={`fa-solid ${copiedPhone === rt.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                        </button>
                      </div>
                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Date:</span>
                        <span className="admin-mcard-value">
                          {new Date(rt.createdAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Compact Operational Cadence Bar */}
      <div className="admin-cadence-bar">
        <div className="admin-cadence-item">
          <span className="admin-cadence-item-label">Today</span>
          <span className="admin-cadence-item-val">{metrics?.todayOrders ?? 0}</span>
        </div>
        <div className="admin-cadence-item">
          <span className="admin-cadence-item-label">7 Days</span>
          <span className="admin-cadence-item-val">{metrics?.weekOrders ?? 0}</span>
        </div>
        <div className="admin-cadence-item">
          <span className="admin-cadence-item-label">This Month</span>
          <span className="admin-cadence-item-val">{metrics?.monthOrders ?? 0}</span>
        </div>
        <div className="admin-cadence-item">
          <span className="admin-cadence-item-label">Avg Pickup</span>
          <span className="admin-cadence-item-val" style={{ color: 'var(--color-secondary)' }}>
            {metrics?.avgAcceptanceSeconds != null
              ? `${Math.round(metrics.avgAcceptanceSeconds / 60)}m`
              : '—'}
          </span>
        </div>
      </div>

      {/* Two Column Section: Recent Trips & Recent Riders */}
      <div className="admin-two-col-grid">
        {/* Recent Trips Card */}
        <div className="admin-card">
          <div className="admin-card-header">
            <h2 className="admin-card-title">
              <i className="fa-solid fa-route" />
              <span>Recent Trips</span>
            </h2>
            <Link href="/portal/trips" className="admin-action-btn">
              View All Trips →
            </Link>
          </div>

          <div className="admin-card-body" style={{ padding: 16 }}>
            {recentOrders.length === 0 ? (
              <div className="admin-empty-state">
                <div className="admin-empty-icon">
                  <i className="fa-regular fa-folder-open" />
                </div>
                <div className="admin-empty-title">No Trips Yet</div>
                <p className="admin-empty-desc">
                  When customers submit requests, they will populate here in real-time.
                </p>
              </div>
            ) : (
              <>
                {/* Desktop Table View */}
                <div className="admin-desktop-table-view">
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Ref</th>
                          <th>Customer Phone</th>
                          <th>Type</th>
                          <th>Status</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentOrders.map((o) => (
                          <tr key={o.id}>
                            <td style={{ fontWeight: 700, color: 'var(--color-primary)' }}>{o.orderReference}</td>
                            <td>
                              <button
                                type="button"
                                className="admin-copy-pill"
                                onClick={() => handleCopyPhone(o.customerPhone)}
                                title="Click to copy"
                              >
                                {o.customerPhone}
                                <i className={`fa-solid ${copiedPhone === o.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                              </button>
                            </td>
                            <td>
                              <span>
                                <i className={`fa-solid ${o.orderType === 'voice' ? 'fa-microphone' : 'fa-comment-dots'}`} style={{ marginRight: 6 }} />
                                {o.orderType === 'voice' ? 'Voice' : 'Text'}
                              </span>
                            </td>
                            <td>
                              <span className={`status-badge ${o.status}`}>{o.status}</span>
                            </td>
                            <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                              {new Date(o.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile Cards View */}
                <div className="admin-mobile-card-list">
                  {recentOrders.map((o) => (
                    <div key={o.id} className="admin-mobile-card">
                      <div className="admin-mcard-top">
                        <div className="admin-mcard-title-group">
                          <span className="admin-mcard-title">{o.orderReference}</span>
                          <i className={`fa-solid ${o.orderType === 'voice' ? 'fa-microphone' : 'fa-comment-dots'}`} style={{ fontSize: '0.85rem', color: '#64748B' }} />
                        </div>
                        <span className={`status-badge ${o.status}`}>{o.status}</span>
                      </div>

                      <div className="admin-mcard-body">
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Customer Contact:</span>
                          <button
                            type="button"
                            className="admin-copy-pill"
                            onClick={() => handleCopyPhone(o.customerPhone)}
                          >
                            {o.customerPhone}
                            <i className={`fa-solid ${copiedPhone === o.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                          </button>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Created:</span>
                          <span className="admin-mcard-value">
                            {new Date(o.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Recent Riders Card */}
        <div className="admin-card">
          <div className="admin-card-header">
            <h2 className="admin-card-title">
              <i className="fa-solid fa-motorcycle" />
              <span>Recent Riders</span>
            </h2>
            <Link href="/portal/riders" className="admin-action-btn">
              Fleet Directory →
            </Link>
          </div>

          <div className="admin-card-body" style={{ padding: 16 }}>
            {recentRiders.length === 0 ? (
              <div className="admin-empty-state">
                <div className="admin-empty-icon">
                  <i className="fa-solid fa-motorcycle" />
                </div>
                <div className="admin-empty-title">No Registered Riders</div>
                <p className="admin-empty-desc">
                  Riders will be listed here upon completing registration.
                </p>
              </div>
            ) : (
              <>
                {/* Desktop Table View */}
                <div className="admin-desktop-table-view">
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Rider</th>
                          <th>Contact</th>
                          <th>Plate</th>
                          <th>Verification</th>
                          <th>Duty</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentRiders.map((r) => (
                          <tr key={r.id}>
                            <td style={{ fontWeight: 700 }}>{r.fullName}</td>
                            <td>
                              <button
                                type="button"
                                className="admin-copy-pill"
                                onClick={() => handleCopyPhone(r.phoneNumber)}
                              >
                                {r.phoneNumber}
                                <i className={`fa-solid ${copiedPhone === r.phoneNumber ? 'fa-check' : 'fa-copy'}`} />
                              </button>
                            </td>
                            <td style={{ fontFamily: 'monospace' }}>{r.motorcycleRegistration}</td>
                            <td>
                              <span className={`status-badge ${r.verificationStatus}`}>
                                {r.verificationStatus}
                              </span>
                            </td>
                            <td>
                              <span className={`status-badge ${r.isAvailable ? 'online' : 'offline'}`}>
                                {r.isAvailable ? '● Online' : '○ Offline'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile Cards View */}
                <div className="admin-mobile-card-list">
                  {recentRiders.map((r) => (
                    <div key={r.id} className="admin-mobile-card">
                      <div className="admin-mcard-top">
                        <span className="admin-mcard-title">{r.fullName}</span>
                        <span className={`status-badge ${r.isAvailable ? 'online' : 'offline'}`}>
                          {r.isAvailable ? '● Online' : '○ Offline'}
                        </span>
                      </div>

                      <div className="admin-mcard-body">
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Phone:</span>
                          <button
                            type="button"
                            className="admin-copy-pill"
                            onClick={() => handleCopyPhone(r.phoneNumber)}
                          >
                            {r.phoneNumber}
                            <i className={`fa-solid ${copiedPhone === r.phoneNumber ? 'fa-check' : 'fa-copy'}`} />
                          </button>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Plate / Bike:</span>
                          <span className="admin-mcard-value">{r.motorcycleRegistration}</span>
                        </div>
                        <div className="admin-mcard-row">
                          <span className="admin-mcard-label">Verification:</span>
                          <span className={`status-badge ${r.verificationStatus}`}>
                            {r.verificationStatus}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Recent Disputes Row — Only shown when there are disputes to review */}
      {recentDisputes.length > 0 && (
        <div className="admin-card">
          <div className="admin-card-header">
            <h2 className="admin-card-title">
              <i className="fa-solid fa-scale-balanced" />
              <span>Recent Disputes &amp; Complaints ({recentDisputes.length})</span>
            </h2>
            <Link href="/portal/disputes" className="admin-action-btn">
              Dispute Workspace →
            </Link>
          </div>

          <div className="admin-card-body" style={{ padding: 16 }}>
            {/* Desktop Table View */}
            <div className="admin-desktop-table-view">
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Dispute Ref</th>
                      <th>Order</th>
                      <th>Reporter</th>
                      <th>Category</th>
                      <th>Status</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentDisputes.map((d) => (
                      <tr key={d.id}>
                        <td style={{ fontWeight: 700, color: 'var(--color-primary)' }}>{d.disputeReference}</td>
                        <td style={{ fontFamily: 'monospace' }}>{d.orderReference || '—'}</td>
                        <td>
                          <span style={{ textTransform: 'capitalize', fontWeight: 600 }}>{d.reporterType}</span> ({d.reporterPhone})
                        </td>
                        <td>
                          <span style={{ textTransform: 'capitalize' }}>
                            {d.category.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td>
                          <span className={`status-badge ${d.status}`}>{d.status}</span>
                        </td>
                        <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                          {new Date(d.createdAt).toLocaleDateString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile Cards View */}
            <div className="admin-mobile-card-list">
              {recentDisputes.map((d) => (
                <div key={d.id} className="admin-mobile-card">
                  <div className="admin-mcard-top">
                    <span className="admin-mcard-title">{d.disputeReference}</span>
                    <span className={`status-badge ${d.status}`}>{d.status}</span>
                  </div>
                  <div className="admin-mcard-body">
                    <div className="admin-mcard-row">
                      <span className="admin-mcard-label">Category:</span>
                      <span className="admin-mcard-value" style={{ textTransform: 'capitalize' }}>
                        {d.category.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="admin-mcard-row">
                      <span className="admin-mcard-label">Reporter:</span>
                      <span className="admin-mcard-value">{d.reporterType} ({d.reporterPhone})</span>
                    </div>
                    <div className="admin-mcard-row">
                      <span className="admin-mcard-label">Date:</span>
                      <span className="admin-mcard-value">{new Date(d.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          REGISTERED CUSTOMERS NUMBERS MODAL / MOBILE BOTTOM SHEET
      ===================================================================== */}
      {showCustomersModal && (
        <div className="admin-modal-overlay" onClick={() => setShowCustomersModal(false)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 740 }}>
            <div className="admin-modal-header">
              <div>
                <h3 className="admin-modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <i className="fa-solid fa-users" />
                  <span>Registered Customer Contacts ({customers.length})</span>
                </h3>
                <span style={{ fontSize: '0.775rem', color: '#64748B' }}>
                  Recorded contact numbers from customer booking requests
                </span>
              </div>
              <button
                type="button"
                className="admin-modal-close"
                onClick={() => setShowCustomersModal(false)}
                aria-label="Close"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="admin-modal-body">
              {/* Search filter input */}
              <div style={{ marginBottom: 16 }}>
                <div className="admin-search-wrap" style={{ maxWidth: '100%' }}>
                  <span className="admin-search-icon">
                    <i className="fa-solid fa-magnifying-glass" />
                  </span>
                  <input
                    type="text"
                    className="admin-search-input"
                    placeholder="Search phone number (e.g. 024...)..."
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    autoFocus
                  />
                </div>
              </div>

              {filteredCustomers.length === 0 ? (
                <div className="admin-empty-state" style={{ padding: 24 }}>
                  <div className="admin-empty-icon">
                    <i className="fa-solid fa-users" />
                  </div>
                  <div className="admin-empty-title">No Customer Numbers Found</div>
                  <p className="admin-empty-desc">
                    {customers.length === 0
                      ? 'No orders have been submitted yet. Every new contact taken will be recorded here.'
                      : 'No numbers match your search.'}
                  </p>
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="admin-desktop-table-view">
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Phone Number</th>
                            <th>Total Orders</th>
                            <th>Completed</th>
                            <th>Channel</th>
                            <th>Last Active</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredCustomers.map((cust) => (
                            <tr key={cust.customerPhone}>
                              <td>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <span style={{ fontFamily: 'monospace', fontSize: '1rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                                    {cust.customerPhone}
                                  </span>
                                  <button
                                    type="button"
                                    className="admin-copy-pill"
                                    onClick={() => handleCopyPhone(cust.customerPhone)}
                                    title="Copy phone number to clipboard"
                                  >
                                    <i className={`fa-solid ${copiedPhone === cust.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                                    <span>{copiedPhone === cust.customerPhone ? 'Copied' : 'Copy'}</span>
                                  </button>
                                </div>
                              </td>
                              <td>
                                <strong>{cust.totalOrders}</strong> order{cust.totalOrders > 1 ? 's' : ''}
                              </td>
                              <td>
                                <span style={{ color: '#059669', fontWeight: 700 }}>
                                  {cust.completedOrders}
                                </span>
                              </td>
                              <td>
                                <span style={{ fontSize: '0.8rem' }}>
                                  <i className={`fa-solid ${cust.voiceOrdersCount >= cust.textOrdersCount ? 'fa-microphone' : 'fa-comment-dots'}`} style={{ marginRight: 6 }} />
                                  {cust.voiceOrdersCount >= cust.textOrdersCount
                                    ? `Voice (${cust.voiceOrdersCount})`
                                    : `Text (${cust.textOrdersCount})`}
                                </span>
                              </td>
                              <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                                {new Date(cust.lastOrderAt).toLocaleDateString()}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="admin-action-btn primary"
                                  onClick={() => {
                                    setShowCustomersModal(false);
                                    navigate('/portal/trips');
                                  }}
                                  style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                                >
                                  Trips →
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Mobile Cards */}
                  <div className="admin-mobile-card-list">
                    {filteredCustomers.map((cust) => (
                      <div key={cust.customerPhone} className="admin-mobile-card">
                        <div className="admin-mcard-top">
                          <span style={{ fontFamily: 'monospace', fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                            {cust.customerPhone}
                          </span>
                          <button
                            type="button"
                            className="admin-copy-pill"
                            onClick={() => handleCopyPhone(cust.customerPhone)}
                          >
                            <i className={`fa-solid ${copiedPhone === cust.customerPhone ? 'fa-check' : 'fa-copy'}`} />
                            <span>{copiedPhone === cust.customerPhone ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                        <div className="admin-mcard-body">
                          <div className="admin-mcard-row">
                            <span className="admin-mcard-label">Total Rides:</span>
                            <span className="admin-mcard-value">{cust.totalOrders} total ({cust.completedOrders} completed)</span>
                          </div>
                          <div className="admin-mcard-row">
                            <span className="admin-mcard-label">Booking Type:</span>
                            <span className="admin-mcard-value">
                              <i className={`fa-solid ${cust.voiceOrdersCount >= cust.textOrdersCount ? 'fa-microphone' : 'fa-comment-dots'}`} style={{ marginRight: 6 }} />
                              {cust.voiceOrdersCount >= cust.textOrdersCount ? `Voice (${cust.voiceOrdersCount})` : `Text (${cust.textOrdersCount})`}
                            </span>
                          </div>
                          <div className="admin-mcard-row">
                            <span className="admin-mcard-label">Last Active:</span>
                            <span className="admin-mcard-value">{new Date(cust.lastOrderAt).toLocaleDateString()}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="admin-modal-footer" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <button
                type="button"
                className="admin-action-btn primary"
                onClick={() => {
                  setShowCustomersModal(false);
                  navigate('/portal/customers');
                }}
              >
                Open Full Customer Directory →
              </button>
              <button
                type="button"
                className="admin-action-btn"
                onClick={() => setShowCustomersModal(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
