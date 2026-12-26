import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { adminService } from '../../services';
import { useRouter } from '../../router';
import type {
  CustomerRecord,
  CustomerExperienceFeedback,
  OrderRatingRecord
} from '../../types';
import './AdminPages.css';

type CustomerSegmentFilter = 'all' | 'repeat' | 'cancelled' | 'voice' | 'text';
type CustomerSortKey = 'recent' | 'most_orders' | 'most_completed' | 'most_cancelled' | 'oldest';

const PAGE_SIZE = 15;

function getWhatsAppUrl(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const intl = digits.startsWith('0') ? `233${digits.slice(1)}` : digits;
  return `https://wa.me/${intl}`;
}

function renderChannelSummary(c: CustomerRecord): React.ReactNode {
  const { voiceOrdersCount, textOrdersCount } = c;
  if (voiceOrdersCount === 0 && textOrdersCount === 0) {
    return <span style={{ color: '#94A3B8' }}>&mdash;</span>;
  }
  if (voiceOrdersCount === textOrdersCount) {
    return (
      <span title={`${voiceOrdersCount} voice, ${textOrdersCount} text`}>
        <i className="fa-solid fa-arrows-left-right" style={{ color: '#6366F1', marginRight: 5 }} />
        Equal ({voiceOrdersCount} each)
      </span>
    );
  }
  if (voiceOrdersCount > textOrdersCount) {
    return (
      <span title={`${voiceOrdersCount} voice, ${textOrdersCount} text`}>
        <i className="fa-solid fa-microphone" style={{ color: '#2563EB', marginRight: 5 }} />
        Voice ({voiceOrdersCount}
        {textOrdersCount > 0 ? ` • ${textOrdersCount} text` : ''})
      </span>
    );
  }
  return (
    <span title={`${textOrdersCount} text, ${voiceOrdersCount} voice`}>
      <i className="fa-solid fa-comment-dots" style={{ color: '#059669', marginRight: 5 }} />
      Text ({textOrdersCount}
      {voiceOrdersCount > 0 ? ` • ${voiceOrdersCount} voice` : ''})
    </span>
  );
}

export const AdminCustomersPage: React.FC = () => {
  const { navigate } = useRouter();
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [feedbackList, setFeedbackList] = useState<CustomerExperienceFeedback[]>([]);
  const [rideRatings, setRideRatings] = useState<OrderRatingRecord[]>([]);
  const [reviewsTab, setReviewsTab] = useState<'popup' | 'ratings'>('popup');
  const [searchQuery, setSearchQuery] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<CustomerSegmentFilter>('all');
  const [sortBy, setSortBy] = useState<CustomerSortKey>('recent');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  const fetchCustomers = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const [data, feedback, ratings] = await Promise.all([
        adminService.getAllCustomers(),
        adminService.getAllCustomerExperienceFeedback(),
        adminService.getAllOrderRatings()
      ]);
      setCustomers(data);
      setFeedbackList(feedback);
      setRideRatings(ratings);
    } catch (err: unknown) {
      const error = err as Error;
      setLoadError(error.message || 'Unable to load customer records. Please try again.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers(false);
  }, [fetchCustomers]);

  const processedCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');

    const filtered = customers.filter((c) => {
      if (q) {
        const rawMatch = c.customerPhone.toLowerCase().includes(q);
        const digitMatch = qDigits.length > 0 && c.customerPhone.replace(/\D/g, '').includes(qDigits);
        if (!rawMatch && !digitMatch) return false;
      }
      if (segmentFilter === 'repeat' && c.totalOrders < 2) return false;
      if (segmentFilter === 'cancelled' && c.cancelledOrders < 1) return false;
      if (segmentFilter === 'voice' && !(c.voiceOrdersCount > c.textOrdersCount)) return false;
      if (segmentFilter === 'text' && !(c.textOrdersCount > c.voiceOrdersCount)) return false;
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'most_orders':
          return b.totalOrders - a.totalOrders || new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime();
        case 'most_completed':
          return b.completedOrders - a.completedOrders || b.totalOrders - a.totalOrders;
        case 'most_cancelled':
          return b.cancelledOrders - a.cancelledOrders || b.totalOrders - a.totalOrders;
        case 'oldest':
          return new Date(a.firstOrderAt).getTime() - new Date(b.firstOrderAt).getTime();
        case 'recent':
        default:
          return new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime();
      }
    });

    return sorted;
  }, [customers, searchQuery, segmentFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(processedCustomers.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedCustomers = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return processedCustomers.slice(start, start + PAGE_SIZE);
  }, [processedCustomers, safePage]);

  const handleCopyPhone = (phone: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

  const handleViewCustomerTrips = (phone: string) => {
    navigate(`/portal/trips?phone=${encodeURIComponent(phone)}`);
  };

  const handleToggleMetricFilter = (target: CustomerSegmentFilter, targetSort?: CustomerSortKey) => {
    if (segmentFilter === target && target !== 'all') {
      setSegmentFilter('all');
    } else {
      setSegmentFilter(target);
      if (targetSort) setSortBy(targetSort);
    }
    setCurrentPage(1);
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setSegmentFilter('all');
    setSortBy('recent');
    setCurrentPage(1);
  };

  if (loading) {
    return (
      <div className="admin-empty-state">
        <div className="admin-spinner" style={{ margin: '0 auto 16px' }} />
        <div className="admin-empty-title">Aggregating Customer Records</div>
        <p className="admin-empty-desc">Cataloguing passenger contacts from orders database...</p>
      </div>
    );
  }

  const totalRidesTaken = customers.reduce((acc, c) => acc + c.totalOrders, 0);
  const completedRidesTaken = customers.reduce((acc, c) => acc + c.completedOrders, 0);
  const repeatCustomersCount = customers.filter((c) => c.totalOrders > 1).length;
  const hasActiveFilters = Boolean(searchQuery.trim()) || segmentFilter !== 'all';

  return (
    <div>
      {/* Metric Cards Row (Interactive quick-filters) */}
      <div className="admin-grid-metrics">
        <div
          className="admin-metric-card accent-blue interactive"
          role="button"
          tabIndex={0}
          onClick={() => handleToggleMetricFilter('all', 'recent')}
          onKeyDown={(e) => e.key === 'Enter' && handleToggleMetricFilter('all', 'recent')}
          style={segmentFilter === 'all' ? { borderColor: 'var(--color-primary)', boxShadow: '0 0 0 2px rgba(6, 58, 155, 0.12)' } : undefined}
          title="Show all registered contacts"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Registered Contacts</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-users" style={{ color: 'var(--color-primary)' }} />
            </span>
          </div>
          <div className="admin-metric-value">{customers.length}</div>
          <span className="admin-metric-subtext">Unique phone numbers</span>
        </div>

        <div
          className="admin-metric-card accent-green interactive"
          role="button"
          tabIndex={0}
          onClick={() => {
            setSegmentFilter('all');
            setSortBy('most_orders');
            setCurrentPage(1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setSegmentFilter('all');
              setSortBy('most_orders');
              setCurrentPage(1);
            }
          }}
          title="Sort customers by highest total bookings"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Total Bookings</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-box-archive" style={{ color: '#059669' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: '#059669' }}>{totalRidesTaken}</div>
          <span className="admin-metric-subtext">Tap to sort by top bookers</span>
        </div>

        <div
          className="admin-metric-card accent-green interactive"
          role="button"
          tabIndex={0}
          onClick={() => {
            setSegmentFilter('all');
            setSortBy('most_completed');
            setCurrentPage(1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setSegmentFilter('all');
              setSortBy('most_completed');
              setCurrentPage(1);
            }
          }}
          title="Sort customers by completed trips"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Completed Trips</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-circle-check" style={{ color: '#059669' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: '#059669' }}>{completedRidesTaken}</div>
          <span className="admin-metric-subtext">Fulfilled deliveries &amp; rides</span>
        </div>

        <div
          className="admin-metric-card accent-blue interactive"
          role="button"
          tabIndex={0}
          onClick={() => handleToggleMetricFilter('repeat', 'most_orders')}
          onKeyDown={(e) => e.key === 'Enter' && handleToggleMetricFilter('repeat', 'most_orders')}
          style={segmentFilter === 'repeat' ? { borderColor: 'var(--color-primary)', boxShadow: '0 0 0 2px rgba(6, 58, 155, 0.16)' } : undefined}
          title="Filter repeat customers (2+ bookings)"
        >
          <div className="admin-metric-header">
            <span className="admin-metric-label">Repeat Customers</span>
            <span className="admin-metric-icon">
              <i className="fa-solid fa-repeat" style={{ color: 'var(--color-primary)' }} />
            </span>
          </div>
          <div className="admin-metric-value" style={{ color: 'var(--color-primary)' }}>
            {repeatCustomersCount}
          </div>
          <span className="admin-metric-subtext">
            {segmentFilter === 'repeat' ? 'Filtering 2+ bookings (tap to clear)' : '2+ bookings • Tap to filter'}
          </span>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            padding: '12px 16px',
            marginBottom: 18,
            background: '#FEF2F2',
            border: '1px solid #FECACA',
            borderRadius: 12,
            color: '#991B1B',
            fontSize: '0.875rem'
          }}
        >
          <span>
            <i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 8 }} />
            {loadError}
          </span>
          <button
            type="button"
            className="admin-action-btn danger"
            onClick={() => fetchCustomers(true)}
          >
            Retry
          </button>
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-users" style={{ color: 'var(--color-primary)', marginRight: 8 }} />
              <span>
                Registered Customers Directory ({processedCustomers.length}
                {processedCustomers.length !== customers.length ? ` of ${customers.length}` : ''})
              </span>
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: 2 }}>
              Everyone who has booked
            </div>
          </div>

          <button
            type="button"
            className="admin-action-btn"
            onClick={() => fetchCustomers(true)}
            disabled={refreshing}
            title="Refresh customer directory"
          >
            <i className={`fa-solid fa-rotate ${refreshing ? 'fa-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>

        <div className="admin-card-body">
          {/* Toolbar: Search + Segment Filters + Sort */}
          <div className="admin-toolbar">
            <div className="admin-search-wrap">
              <span className="admin-search-icon">
                <i className="fa-solid fa-magnifying-glass" />
              </span>
              <input
                type="text"
                className="admin-search-input"
                style={{ paddingRight: searchQuery ? 34 : 12 }}
                placeholder="Search phone number (e.g. 024, 055)..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setCurrentPage(1);
                  }}
                  aria-label="Clear phone search"
                  title="Clear search"
                  style={{
                    position: 'absolute',
                    right: 8,
                    background: 'none',
                    border: 'none',
                    color: '#64748B',
                    fontSize: '1.1rem',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    lineHeight: 1
                  }}
                >
                  &times;
                </button>
              )}
            </div>

            <div className="admin-filter-group">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'repeat', label: 'Repeat (2+)' },
                  { id: 'cancelled', label: 'Has Cancellations' },
                  { id: 'voice', label: 'Voice Preferred' },
                  { id: 'text', label: 'Text Preferred' }
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  className={`admin-filter-btn ${segmentFilter === pill.id ? 'active' : ''}`}
                  onClick={() => {
                    setSegmentFilter(pill.id);
                    setCurrentPage(1);
                  }}
                >
                  {pill.label}
                </button>
              ))}

              <select
                className="admin-select"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as CustomerSortKey);
                  setCurrentPage(1);
                }}
                aria-label="Sort customers"
                title="Sort customers"
              >
                <option value="recent">Sort: Most Recent</option>
                <option value="most_orders">Sort: Most Requests</option>
                <option value="most_completed">Sort: Most Completed</option>
                <option value="most_cancelled">Sort: Most Cancelled</option>
                <option value="oldest">Sort: Oldest First</option>
              </select>
            </div>
          </div>

          {/* Table or Mobile Cards */}
          {processedCustomers.length === 0 ? (
            <div className="admin-empty-state">
              <div className="admin-empty-icon">
                <i className="fa-solid fa-users" />
              </div>
              <div className="admin-empty-title">No Customer Records Found</div>
              <p className="admin-empty-desc">
                {customers.length === 0
                  ? 'No customers yet.'
                  : 'No customers match your current search or segment filter.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="admin-action-btn"
                  style={{ marginTop: 14 }}
                  onClick={handleResetFilters}
                >
                  Clear Search &amp; Filters
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop Table View (>= 769px) */}
              <div className="admin-desktop-table-view">
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Customer Phone Number</th>
                        <th>Total Requests</th>
                        <th>Completed Rides</th>
                        <th>Cancelled</th>
                        <th>Preferred Channel</th>
                        <th>First Order</th>
                        <th>Most Recent</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedCustomers.map((c) => (
                        <tr key={c.customerPhone}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontFamily: 'monospace', fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                {c.customerPhone}
                              </span>
                              <button
                                type="button"
                                className={`admin-copy-pill ${copiedPhone === c.customerPhone ? 'copied' : ''}`}
                                onClick={(e) => handleCopyPhone(c.customerPhone, e)}
                                title="Copy phone number to clipboard"
                              >
                                {copiedPhone === c.customerPhone ? (
                                  <>
                                    <i className="fa-solid fa-check" style={{ marginRight: 4 }} /> Copied
                                  </>
                                ) : (
                                  <>
                                    <i className="fa-regular fa-copy" style={{ marginRight: 4 }} /> Copy
                                  </>
                                )}
                              </button>
                              <a
                                href={`tel:${c.customerPhone}`}
                                className="admin-copy-pill"
                                title={`Call ${c.customerPhone}`}
                                aria-label={`Call ${c.customerPhone}`}
                                style={{ textDecoration: 'none' }}
                              >
                                <i className="fa-solid fa-phone" style={{ color: '#059669' }} />
                              </a>
                              <a
                                href={getWhatsAppUrl(c.customerPhone)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="admin-copy-pill"
                                title={`WhatsApp ${c.customerPhone}`}
                                aria-label={`Message ${c.customerPhone} on WhatsApp`}
                                style={{ textDecoration: 'none' }}
                              >
                                <i className="fa-brands fa-whatsapp" style={{ color: '#16A34A', fontSize: '0.92rem' }} />
                              </a>
                            </div>
                          </td>
                          <td>
                            <strong>{c.totalOrders}</strong> {c.totalOrders === 1 ? 'request' : 'requests'}
                          </td>
                          <td>
                            <span style={{ color: '#059669', fontWeight: 700 }}>
                              {c.completedOrders}
                            </span>
                          </td>
                          <td>
                            <span style={{ color: c.cancelledOrders > 0 ? '#DC2626' : '#64748B', fontWeight: c.cancelledOrders > 0 ? 700 : 400 }}>
                              {c.cancelledOrders}
                            </span>
                          </td>
                          <td>
                            <span style={{ fontSize: '0.85rem' }}>
                              {renderChannelSummary(c)}
                            </span>
                          </td>
                          <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                            {new Date(c.firstOrderAt).toLocaleDateString()}
                          </td>
                          <td style={{ color: '#64748B', fontSize: '0.8rem' }}>
                            {new Date(c.lastOrderAt).toLocaleDateString()}{' '}
                            {new Date(c.lastOrderAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="admin-action-btn primary"
                              onClick={() => handleViewCustomerTrips(c.customerPhone)}
                              style={{ padding: '5px 11px', fontSize: '0.75rem', minHeight: 34 }}
                              title={`View all trips for ${c.customerPhone}`}
                            >
                              View Trips ({c.totalOrders}) <i className="fa-solid fa-chevron-right" style={{ marginLeft: 4 }} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards View (< 769px) */}
              <div className="admin-mobile-card-list">
                {paginatedCustomers.map((c) => (
                  <div key={c.customerPhone} className="admin-mobile-card">
                    <div className="admin-mcard-top">
                      <span style={{ fontFamily: 'monospace', fontSize: '1.1rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                        {c.customerPhone}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <a
                          href={`tel:${c.customerPhone}`}
                          className="admin-copy-pill"
                          title={`Call ${c.customerPhone}`}
                          aria-label={`Call ${c.customerPhone}`}
                          style={{ textDecoration: 'none', padding: '5px 9px' }}
                        >
                          <i className="fa-solid fa-phone" style={{ color: '#059669' }} />
                        </a>
                        <a
                          href={getWhatsAppUrl(c.customerPhone)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="admin-copy-pill"
                          title={`WhatsApp ${c.customerPhone}`}
                          aria-label={`WhatsApp ${c.customerPhone}`}
                          style={{ textDecoration: 'none', padding: '5px 9px' }}
                        >
                          <i className="fa-brands fa-whatsapp" style={{ color: '#16A34A' }} />
                        </a>
                        <button
                          type="button"
                          className={`admin-copy-pill ${copiedPhone === c.customerPhone ? 'copied' : ''}`}
                          onClick={(e) => handleCopyPhone(c.customerPhone, e)}
                        >
                          {copiedPhone === c.customerPhone ? (
                            <>
                              <i className="fa-solid fa-check" style={{ marginRight: 4 }} /> Copied
                            </>
                          ) : (
                            <>
                              <i className="fa-regular fa-copy" style={{ marginRight: 4 }} /> Copy
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="admin-mcard-body">
                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Rides:</span>
                        <span className="admin-mcard-value">
                          <strong>{c.totalOrders} total</strong>
                          {' • '}
                          <span style={{ color: '#059669' }}>{c.completedOrders} completed</span>
                          {c.cancelledOrders > 0 && (
                            <>
                              {' • '}
                              <span style={{ color: '#DC2626' }}>{c.cancelledOrders} cancelled</span>
                            </>
                          )}
                        </span>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">Booking Channel:</span>
                        <span className="admin-mcard-value">
                          {renderChannelSummary(c)}
                        </span>
                      </div>

                      <div className="admin-mcard-row">
                        <span className="admin-mcard-label">First / Last Order:</span>
                        <span className="admin-mcard-value">
                          {new Date(c.firstOrderAt).toLocaleDateString()} &rarr;{' '}
                          {new Date(c.lastOrderAt).toLocaleDateString()}{' '}
                          {new Date(c.lastOrderAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    </div>

                    <div className="admin-mcard-actions">
                      <button
                        type="button"
                        className="admin-action-btn primary"
                        style={{ width: '100%', minHeight: 44 }}
                        onClick={() => handleViewCustomerTrips(c.customerPhone)}
                      >
                        <i className="fa-solid fa-route" style={{ marginRight: 6 }} />
                        View Customer Trips ({c.totalOrders})
                        <i className="fa-solid fa-chevron-right" style={{ marginLeft: 6 }} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Pagination Footer */}
        {processedCustomers.length > PAGE_SIZE && (
          <div className="admin-pagination">
            <div className="admin-pagination-info">
              Showing {(safePage - 1) * PAGE_SIZE + 1}&ndash;
              {Math.min(safePage * PAGE_SIZE, processedCustomers.length)} of {processedCustomers.length} customers
            </div>
            <div className="admin-pagination-controls">
              <button
                type="button"
                className="admin-page-btn"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              >
                &larr; Prev
              </button>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#475569', padding: '0 8px' }}>
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                className="admin-page-btn"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              >
                Next &rarr;
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Customer Reviews Card (Popup Experience + Ride Ratings) */}
      <div className="admin-card" style={{ marginTop: 20 }}>
        <div className="admin-card-header" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 className="admin-card-title">
              <i className="fa-solid fa-star" style={{ color: '#D97706', marginRight: 8 }} />
              <span>Customer Reviews ({feedbackList.length + rideRatings.length})</span>
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: 2 }}>
              Ride &amp; app experience feedback and rider ratings
            </div>
          </div>

          <div className="admin-filter-group">
            <button
              type="button"
              className={`admin-filter-btn ${reviewsTab === 'popup' ? 'active' : ''}`}
              onClick={() => setReviewsTab('popup')}
            >
              App &amp; Ride Feedback ({feedbackList.length})
            </button>
            <button
              type="button"
              className={`admin-filter-btn ${reviewsTab === 'ratings' ? 'active' : ''}`}
              onClick={() => setReviewsTab('ratings')}
            >
              Rider Ratings ({rideRatings.length})
            </button>
          </div>
        </div>

        <div className="admin-card-body">
          {(() => {
            const rideScores = feedbackList
              .map((f) => f.rideRating)
              .filter((n): n is number => n != null);
            const appScores = feedbackList
              .map((f) => f.appRating)
              .filter((n): n is number => n != null);
            const avgRide =
              rideScores.length > 0
                ? (rideScores.reduce((a, b) => a + b, 0) / rideScores.length).toFixed(1)
                : null;
            const avgApp =
              appScores.length > 0
                ? (appScores.reduce((a, b) => a + b, 0) / appScores.length).toFixed(1)
                : null;

            return (avgRide || avgApp) ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                {avgRide && (
                  <span
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      background: '#FEF3C7',
                      color: '#92400E',
                      fontSize: '0.8rem',
                      fontWeight: 700
                    }}
                  >
                    Avg Ride: ★ {avgRide} / 5 ({rideScores.length})
                  </span>
                )}
                {avgApp && (
                  <span
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      background: '#EFF6FF',
                      color: '#063A9B',
                      fontSize: '0.8rem',
                      fontWeight: 700
                    }}
                  >
                    Avg App: ★ {avgApp} / 5 ({appScores.length})
                  </span>
                )}
              </div>
            ) : null;
          })()}

          {reviewsTab === 'popup' ? (
            feedbackList.length === 0 ? (
              <div style={{ fontSize: '0.86rem', color: '#64748B', padding: '12px 0' }}>
                No ride &amp; app experience feedback submitted yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {feedbackList.map((fb) => (
                  <div
                    key={fb.id}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      background: '#F8FAFC',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      fontSize: '0.85rem'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 12,
                        alignItems: 'center',
                        justifyContent: 'space-between'
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontWeight: 600, color: '#0F172A' }}>
                        {fb.rideRating != null && (
                          <span>
                            Ride: <span style={{ color: '#D97706' }}>{'★'.repeat(fb.rideRating)}</span>{' '}
                            ({fb.rideRating}/5)
                          </span>
                        )}
                        {fb.appRating != null && (
                          <span>
                            App: <span style={{ color: '#D97706' }}>{'★'.repeat(fb.appRating)}</span>{' '}
                            ({fb.appRating}/5)
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                        {fb.orderReference ? `${fb.orderReference} • ` : ''}
                        {fb.customerPhone ? `${fb.customerPhone} • ` : ''}
                        {new Date(fb.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    {fb.comment && (
                      <div style={{ color: '#334155', marginTop: 2 }}>{fb.comment}</div>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : rideRatings.length === 0 ? (
            <div style={{ fontSize: '0.86rem', color: '#64748B', padding: '12px 0' }}>
              No rider ratings submitted yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {rideRatings.map((rt) => (
                <div
                  key={rt.id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    border: '1px solid #E2E8F0',
                    background: '#F8FAFC',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: '0.85rem'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 12,
                      alignItems: 'center',
                      justifyContent: 'space-between'
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontWeight: 600, color: '#0F172A' }}>
                      <span>
                        <span style={{ color: '#D97706' }}>{'★'.repeat(rt.rating)}</span> ({rt.rating}/5)
                      </span>
                      <span style={{ color: '#334155' }}>Rider: {rt.riderName}</span>
                    </div>
                    <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                      {rt.orderReference ? `${rt.orderReference} • ` : ''}
                      {rt.customerPhone ? `${rt.customerPhone} • ` : ''}
                      {new Date(rt.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  {rt.reviewNote && (
                    <div style={{ color: '#334155', marginTop: 2 }}>{rt.reviewNote}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
