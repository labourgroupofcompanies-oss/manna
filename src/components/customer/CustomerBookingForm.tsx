import React, { useState, useId, useEffect, useMemo, Suspense, lazy } from 'react';
import { useVoiceRecorder } from '../../hooks/useVoiceRecorder';
import { validateGhanaPhone } from '../../utils/formatters';
import { toFriendlyErrorMessage } from '../../utils/errorMessages';
import { getSupportPhone, getSupportTelLink, getSupportWhatsAppLink } from '../../utils/support';
import { QUICK_NOTE_CHIPS, type ServiceType } from '../../utils/orderGuidance';
import { orderService } from '../../services/orders/orderService';
import { pushNotificationService } from '../../services/firebase/pushNotificationService';
import { pricingService } from '../../services/pricing/pricingService';
import { mediaUploadManager } from '../../services/storage/mediaUploadManager';
import { offlineMediaQueue, type QueuedUploadItem } from '../../services/storage/offlineMediaQueue';
import { MannaHeroBanner } from '../common/MannaHeroBanner';
import type { Order, PricingArea, AreaFare } from '../../types';
import './CustomerBookingForm.css';

const VoiceRecorder = lazy(() =>
  import('../voice/VoiceRecorder').then((m) => ({ default: m.VoiceRecorder }))
);
const OrderTracker = lazy(() =>
  import('./OrderTracker').then((m) => ({ default: m.OrderTracker }))
);

export interface CustomerBookingFormProps {
  onOrderSubmitted?: (order: Order) => void;
  onSwitchToTrack?: () => void;
  onOpenFeedback?: () => void;
}

export const CustomerBookingForm: React.FC<CustomerBookingFormProps> = ({
  onOrderSubmitted,
  onSwitchToTrack,
  onOpenFeedback
}) => {
  const phoneInputId = useId();
  const pickupAreaSelectId = useId();
  const dropoffAreaSelectId = useId();
  const landmarkInputId = useId();

  // Contact number state (remember last used phone for repeat bookings)
  const [phone, setPhone] = useState(() => {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    try {
      return window.localStorage.getItem('okada_customer_phone') || '';
    } catch {
      return '';
    }
  });
  const [phoneTouched, setPhoneTouched] = useState(false);

  // Service type: 'ride' (default) or 'delivery'
  const [serviceType, setServiceType] = useState<ServiceType>('ride');

  // Admin-configured Areas & Route Fares (hydrated from local cache for instant first render)
  const [areas, setAreas] = useState<PricingArea[]>(() => pricingService.getCachedAreas());
  const [areaFares, setAreaFares] = useState<AreaFare[]>(() => pricingService.getCachedAreaFares());
  const [loadingPricing, setLoadingPricing] = useState(
    () => pricingService.getCachedAreas().length === 0
  );

  const [pickupAreaId, setPickupAreaId] = useState('');
  const [dropoffAreaId, setDropoffAreaId] = useState('');
  const [areasTouched, setAreasTouched] = useState(false);

  // Order mode state: 'type' or 'voice' (default: 'type')
  const [orderMode, setOrderMode] = useState<'type' | 'voice'>('type');
  const [landmarkNote, setLandmarkNote] = useState('');
  const [voiceTouched, setVoiceTouched] = useState(false);

  // Voice recording hook
  const voiceRecorder = useVoiceRecorder();

  // Submission & Transfer states
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadPercentage, setUploadPercentage] = useState<number | null>(null);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [submittedOrder, setSubmittedOrder] = useState<Order | null>(null);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);
  const [pendingOfflineItems, setPendingOfflineItems] = useState<QueuedUploadItem[]>([]);
  const [isSyncingOffline, setIsSyncingOffline] = useState(false);
  const [onlineRidersCount, setOnlineRidersCount] = useState<number | null>(null);

  // Load admin-configured areas and fares (stale-while-revalidate)
  useEffect(() => {
    let active = true;
    if (areas.length === 0) {
      setLoadingPricing(true);
    }
    Promise.all([pricingService.getAreas(false), pricingService.getAreaFares(false)])
      .then(([fetchedAreas, fetchedFares]) => {
        if (!active) return;
        setAreas(fetchedAreas);
        setAreaFares(fetchedFares);
      })
      .finally(() => {
        if (active) setLoadingPricing(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Check online rider availability on mount (and every 20s)
  useEffect(() => {
    let active = true;
    const fetchCount = async () => {
      const count = await orderService.getOnlineRidersCount();
      if (active) setOnlineRidersCount(count);
    };
    fetchCount();
    const id = setInterval(fetchCount, 20000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  // Subscribe to offline queue changes
  useEffect(() => {
    const unsubscribe = offlineMediaQueue.subscribe((items) => {
      setPendingOfflineItems(items);
    });
    return unsubscribe;
  }, []);

  // Group areas by zone for tidy dropdown navigation
  const areasByZone = useMemo(() => {
    const groups: Record<string, PricingArea[]> = {};
    for (const area of areas) {
      const zone = area.zone || 'General';
      if (!groups[zone]) groups[zone] = [];
      groups[zone].push(area);
    }
    return groups;
  }, [areas]);

  const zoneNames = useMemo(() => Object.keys(areasByZone), [areasByZone]);
  const pickupAreaObj = useMemo(
    () => areas.find((a) => a.id === pickupAreaId) || null,
    [areas, pickupAreaId]
  );
  const dropoffAreaObj = useMemo(
    () => areas.find((a) => a.id === dropoffAreaId) || null,
    [areas, dropoffAreaId]
  );

  // Resolve exact fare for selected route
  const fareLookup = useMemo(
    () => pricingService.resolveFare(areaFares, pickupAreaId, dropoffAreaId, serviceType),
    [areaFares, pickupAreaId, dropoffAreaId, serviceType]
  );

  const handleSyncOffline = async () => {
    if (isSyncingOffline) return;
    setIsSyncingOffline(true);
    try {
      await mediaUploadManager.syncOfflineQueue();
    } finally {
      setIsSyncingOffline(false);
    }
  };

  // Validation
  const phoneValidation = validateGhanaPhone(phone);
  const isPhoneValid = phoneValidation.isValid;
  const areAreasSelected = Boolean(pickupAreaObj && dropoffAreaObj);
  const isFareReady = areAreasSelected && fareLookup.found && fareLookup.amount != null;

  const isDetailsValid =
    orderMode === 'type'
      ? true // Pickup & Drop-off areas are already selected; landmark note is optional
      : Boolean(voiceRecorder.audioBlob) && !voiceRecorder.isRecording;

  // Never block booking solely because an admin hasn't configured a fixed fare for this route pair yet
  const isFormValid = isPhoneValid && areAreasSelected && isDetailsValid;

  const buildOrderDescription = (): string => {
    const label = serviceType === 'delivery' ? 'Parcel' : 'Ride';
    const route = `${pickupAreaObj?.name || ''} → ${dropoffAreaObj?.name || ''}`;
    const trimmedLandmark = landmarkNote.trim();
    if (trimmedLandmark) {
      return `${label}: ${route} | Spot/Note: ${trimmedLandmark}`;
    }
    return `${label}: ${route}`;
  };

  const focusFieldById = (id: string) => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(id) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus();
    }
  };

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPhone(e.target.value);
    if (submissionError) setSubmissionError(null);
  };

  const handleSwapAreas = () => {
    setPickupAreaId(dropoffAreaId);
    setDropoffAreaId(pickupAreaId);
    if (submissionError) setSubmissionError(null);
  };

  const handleToggleQuickNote = (chip: string) => {
    const trimmed = landmarkNote.trim();
    const parts = trimmed ? trimmed.split(',').map((p) => p.trim()).filter(Boolean) : [];
    const existsIndex = parts.findIndex((p) => p.toLowerCase() === chip.toLowerCase());

    if (existsIndex >= 0) {
      parts.splice(existsIndex, 1);
    } else {
      parts.push(chip);
    }
    setLandmarkNote(parts.join(', '));
    if (submissionError) setSubmissionError(null);
  };

  const isChipActive = (chip: string) => {
    const parts = landmarkNote
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    return parts.includes(chip.toLowerCase());
  };

  // Handle Order Submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!isFormValid) {
      setPhoneTouched(true);
      setAreasTouched(true);
      if (orderMode === 'voice') {
        setVoiceTouched(true);
      }

      if (!isPhoneValid) {
        setSubmissionError(phoneValidation.error || 'Please enter a valid 10-digit Ghana phone number.');
        focusFieldById(phoneInputId);
      } else if (!pickupAreaId) {
        setSubmissionError('Please select your Pickup Area first.');
        focusFieldById(pickupAreaSelectId);
      } else if (!dropoffAreaId) {
        setSubmissionError('Please select your Destination Area first.');
        focusFieldById(dropoffAreaSelectId);
      } else if (!isDetailsValid && orderMode === 'voice') {
        setSubmissionError(
          voiceRecorder.isRecording
            ? 'Please tap "Done" to finish your voice note before booking.'
            : 'Please record a voice note first, or switch to "Type Landmark".'
        );
      }
      return;
    }

    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      Notification.requestPermission().catch(() => {});
    }

    setIsSubmitting(true);
    setSubmissionError(null);
    setOfflineNotice(null);
    setUploadPercentage(null);

    try {
      const pickupName = pickupAreaObj?.name || '';
      const dropoffName = dropoffAreaObj?.name || '';
      const fareAmount = fareLookup.amount ?? undefined;
      const formattedDescription = buildOrderDescription();

      const response = await orderService.submitOrder(
        {
          customerPhone: phoneValidation.formatted || phone.trim(),
          orderType: orderMode === 'type' ? 'text' : 'voice',
          serviceType,
          orderDescription: orderMode === 'type' ? formattedDescription : undefined,
          pickupStation: pickupName || undefined,
          pickupArea: pickupName || undefined,
          dropoffArea: dropoffName || undefined,
          fareAmount,
          audioFile:
            orderMode === 'voice' && voiceRecorder.audioBlob
              ? voiceRecorder.audioBlob
              : undefined,
          durationSeconds: voiceRecorder.recordingDuration
        },
        ({ percentage }) => {
          setUploadPercentage(percentage);
        }
      );

      if (response.isQueuedOffline) {
        setOfflineNotice(
          response.message ||
            'Saved offline. Your order will be sent automatically once internet is back.'
        );
        return;
      }

      if (!response.success || !response.orderReference) {
        setSubmissionError(
          toFriendlyErrorMessage(
            response.error,
            'We could not send your request right now. Please try again.'
          )
        );
        return;
      }

      const normalizedPhone = phoneValidation.formatted || phone.trim();
      if (typeof window !== 'undefined' && window.localStorage && normalizedPhone) {
        try {
          window.localStorage.setItem('okada_customer_phone', normalizedPhone);
        } catch {
          // ignore storage quota errors
        }
      }

      const confirmedOrder: Order = {
        id: response.orderId || response.orderReference,
        orderReference: response.orderReference,
        bookingToken: response.bookingToken,
        customerPhone: normalizedPhone,
        orderType: orderMode === 'type' ? 'text' : 'voice',
        serviceType,
        requestDescription: orderMode === 'type' ? formattedDescription : 'Voice Order Request',
        pickupStation: pickupName || null,
        pickupArea: pickupName || null,
        dropoffArea: dropoffName || null,
        fareAmount: fareAmount ?? null,
        voiceRecordingPath: response.voiceRecordingPath || null,
        voiceNote:
          orderMode === 'voice' && voiceRecorder.audioUrl
            ? {
                audioUrl: voiceRecorder.audioUrl,
                durationSeconds: voiceRecorder.recordingDuration
              }
            : undefined,
        status: response.status || 'pending',
        createdAt: response.createdAt || new Date().toISOString(),
        updatedAt: response.createdAt || new Date().toISOString()
      };

      orderService.saveOrderToLocalHistory(confirmedOrder);

      pushNotificationService
        .notifyOrderCreated({
          orderReference: confirmedOrder.orderReference,
          bookingToken: response.bookingToken,
          orderId: confirmedOrder.id,
          orderType: confirmedOrder.orderType,
          serviceType: confirmedOrder.serviceType,
          customerPhone: confirmedOrder.customerPhone,
          orderDescription: `${pickupName} → ${dropoffName}${fareAmount != null ? ` (GH₵ ${fareAmount.toFixed(2)})` : ''}`,
          pickupStation: pickupName || undefined,
          dispatchWave: 1
        })
        .catch((notifyErr) => {
          console.warn('Push notification dispatch warning:', notifyErr);
        });

      pushNotificationService
        .registerCustomerNotifications({
          orderReference: confirmedOrder.orderReference,
          phoneNumber: confirmedOrder.customerPhone
        })
        .catch(() => {});

      setSubmittedOrder(confirmedOrder);
      if (onOrderSubmitted) {
        onOrderSubmitted(confirmedOrder);
      }
    } catch (err: unknown) {
      setSubmissionError(
        toFriendlyErrorMessage(
          err,
          'We could not send your request right now. Please check your internet and try again.'
        )
      );
    } finally {
      setIsSubmitting(false);
      setUploadPercentage(null);
    }
  };

  const handleResetForNewRide = () => {
    setSubmittedOrder(null);
    setPickupAreaId('');
    setDropoffAreaId('');
    setLandmarkNote('');
    setAreasTouched(false);
    setVoiceTouched(false);
    setSubmissionError(null);
    setPhoneTouched(false);
    voiceRecorder.resetRecording();
  };

  if (submittedOrder) {
    return (
      <div className="okada-screen-wrapper">
        <MannaHeroBanner ariaLabel="Meyourm Hero Banner" />
        <div className="okada-white-sheet order-success-sheet">
          <Suspense
            fallback={
              <div style={{ padding: '2rem', textAlign: 'center', color: '#475569', fontWeight: 600 }}>
                Loading order tracker...
              </div>
            }
          >
            <OrderTracker
              order={submittedOrder}
              onOrderUpdated={(updated) => setSubmittedOrder(updated)}
              onBookAnother={handleResetForNewRide}
              onTrackAnother={onSwitchToTrack}
            />
          </Suspense>
          <div className="accra-skyline-footer" aria-hidden="true" />
        </div>
      </div>
    );
  }

  return (
    <div className="okada-screen-wrapper">
      <MannaHeroBanner ariaLabel="Meyourm Branding Header" />

      <div className="okada-white-sheet">
        {/* Subtle online riders pill */}
        {onlineRidersCount !== null && onlineRidersCount > 0 && (
          <div className="online-riders-pill" role="status">
            <span className="online-dot" />
            <span>
              {onlineRidersCount} {onlineRidersCount === 1 ? 'rider' : 'riders'} nearby
            </span>
          </div>
        )}

        {onlineRidersCount === 0 && (
          <div
            className="online-riders-pill"
            role="status"
            style={{
              background: '#FFFBEB',
              borderColor: '#FDE68A',
              color: '#92400E'
            }}
          >
            <i className="fa-solid fa-clock" aria-hidden="true" style={{ fontSize: '0.8rem' }} />
            <span>Riders are busy right now — pickup may take a few extra minutes</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="booking-form-content">
          {/* 1. Phone Number */}
          <div className="compact-field-group">
            <label htmlFor={phoneInputId} className="compact-label">
              1. Your Phone Number
            </label>
            <div className={`phone-input-box ${isPhoneValid ? 'valid' : ''}`}>
              <div className="phone-icon-addon" aria-hidden="true">
                <i className="fa-solid fa-mobile-screen-button" style={{ color: '#063A9B', fontSize: '1.05rem' }} />
              </div>
              <input
                id={phoneInputId}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="e.g. 0245660622"
                value={phone}
                onChange={handlePhoneChange}
                onBlur={() => setPhoneTouched(true)}
                className="phone-native-input"
                aria-describedby="phone-feedback-msg"
              />
              {isPhoneValid && (
                <span className="phone-valid-check" aria-hidden="true">
                  <i className="fa-solid fa-check" />
                </span>
              )}
            </div>

            {phoneTouched && !isPhoneValid && (
              <div id="phone-feedback-msg" className="phone-feedback-row" aria-live="polite">
                <span className="feedback-error-text">
                  {phoneValidation.error || 'Enter a valid 10-digit Ghana number'}
                </span>
              </div>
            )}
          </div>

          {/* 2. Ride or Parcel Switcher */}
          <div className="compact-segment-bar" role="radiogroup" aria-label="Service type">
            <button
              type="button"
              role="radio"
              aria-checked={serviceType === 'ride'}
              className={`compact-segment-btn ${serviceType === 'ride' ? 'active' : ''}`}
              onClick={() => setServiceType('ride')}
            >
              <i className="fa-solid fa-motorcycle" aria-hidden="true" style={{ marginRight: '6px' }} />
              Ride
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={serviceType === 'delivery'}
              className={`compact-segment-btn ${serviceType === 'delivery' ? 'active' : ''}`}
              onClick={() => setServiceType('delivery')}
            >
              <i className="fa-solid fa-box" aria-hidden="true" style={{ marginRight: '6px' }} />
              Parcel
            </button>
          </div>

          {/* 3. Simple Area-to-Area Route Picker + Instant Fare */}
          <div className="compact-field-group">
            <label className="compact-label">2. Choose Your Route</label>

            <div className="area-route-card">
              <div className="route-timeline" aria-hidden="true">
                <span className="route-dot route-dot-pickup" />
                <span className="route-line" />
                <span className="route-dot route-dot-dest" />
              </div>

              <div className="area-selects-stack">
                <div className="area-select-group">
                  <label htmlFor={pickupAreaSelectId} className="route-field-label">
                    {serviceType === 'delivery' ? 'Pickup Area' : 'From (Pickup Area)'}
                  </label>
                  <select
                    id={pickupAreaSelectId}
                    value={pickupAreaId}
                    onChange={(e) => {
                      setPickupAreaId(e.target.value);
                      if (submissionError) setSubmissionError(null);
                    }}
                    className="area-native-select"
                    disabled={loadingPricing}
                  >
                    <option value="">
                      {loadingPricing ? 'Loading areas...' : 'Select pickup area'}
                    </option>
                    {zoneNames.length > 1
                      ? zoneNames.map((zone) => (
                          <optgroup key={zone} label={zone}>
                            {areasByZone[zone].map((area) => (
                              <option key={area.id} value={area.id}>
                                {area.name}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      : areas.map((area) => (
                          <option key={area.id} value={area.id}>
                            {area.name}
                          </option>
                        ))}
                  </select>
                </div>

                <div className="route-divider-row">
                  <div className="route-divider-line" />
                  {(pickupAreaId || dropoffAreaId) && (
                    <button
                      type="button"
                      className="btn-swap-route"
                      onClick={handleSwapAreas}
                      title="Swap pickup and drop-off"
                      aria-label="Swap pickup and drop-off"
                    >
                      <i className="fa-solid fa-arrows-up-down" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="area-select-group">
                  <label htmlFor={dropoffAreaSelectId} className="route-field-label">
                    {serviceType === 'delivery' ? 'Drop-off Area' : 'To (Destination Area)'}
                  </label>
                  <select
                    id={dropoffAreaSelectId}
                    value={dropoffAreaId}
                    onChange={(e) => {
                      setDropoffAreaId(e.target.value);
                      if (submissionError) setSubmissionError(null);
                    }}
                    className="area-native-select"
                    disabled={loadingPricing}
                  >
                    <option value="">
                      {loadingPricing ? 'Loading areas...' : 'Select destination area'}
                    </option>
                    {zoneNames.length > 1
                      ? zoneNames.map((zone) => (
                          <optgroup key={zone} label={zone}>
                            {areasByZone[zone].map((area) => (
                              <option key={area.id} value={area.id}>
                                {area.name}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      : areas.map((area) => (
                          <option key={area.id} value={area.id}>
                            {area.name}
                          </option>
                        ))}
                  </select>
                </div>
              </div>
            </div>

            {areasTouched && !areAreasSelected && (
              <div className="phone-feedback-row" aria-live="polite">
                <span className="feedback-error-text">
                  Please select both Pickup Area and Destination Area to see your fare.
                </span>
              </div>
            )}

            {/* Instant Fare Preview Card */}
            {areAreasSelected && fareLookup.found && fareLookup.amount != null && (
              <div className="fare-preview-card" role="status" aria-live="polite">
                <div className="fare-preview-left">
                  <span className="fare-preview-eyebrow">
                    {serviceType === 'delivery' ? 'Parcel Fare' : 'Trip Fare'}
                  </span>
                  <span className="fare-preview-route">
                    {pickupAreaObj?.name} → {dropoffAreaObj?.name}
                  </span>
                </div>
                <div className="fare-preview-right">
                  <span className="fare-preview-price">GH₵ {fareLookup.amount.toFixed(2)}</span>
                  <span className="fare-preview-tag">Pay rider directly • No upfront fee</span>
                </div>
              </div>
            )}

            {areAreasSelected && !fareLookup.found && !loadingPricing && (
              <div className="fare-unavailable-card" role="status" aria-live="polite">
                <span aria-hidden="true">
                  <i className="fa-solid fa-circle-info" />
                </span>
                <span>
                  Standard local fare for <strong>{pickupAreaObj?.name} → {dropoffAreaObj?.name}</strong> — pay your rider directly on arrival.
                </span>
              </div>
            )}
          </div>

          {/* 4. Optional Landmark / Voice Details */}
          <div className="compact-field-group">
            <div className="compact-label-row">
              <label className="compact-label">3. Exact Spot or Voice Note</label>
              <span className="compact-optional-badge">
                {orderMode === 'type' ? 'Optional' : 'Required for Voice'}
              </span>
            </div>

            <div className="order-methods-row compact-methods" role="tablist" aria-label="Details method">
              <button
                type="button"
                role="tab"
                aria-selected={orderMode === 'type'}
                className={`compact-method-btn ${orderMode === 'type' ? 'active' : ''}`}
                onClick={() => {
                  setOrderMode('type');
                  if (submissionError) setSubmissionError(null);
                }}
              >
                <i className="fa-solid fa-keyboard" aria-hidden="true" />
                <span>Type Landmark</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={orderMode === 'voice'}
                className={`compact-method-btn ${orderMode === 'voice' ? 'active' : ''}`}
                onClick={() => {
                  setOrderMode('voice');
                  if (submissionError) setSubmissionError(null);
                }}
              >
                <i className="fa-solid fa-microphone" aria-hidden="true" />
                <span>Voice Note</span>
              </button>
            </div>

            {orderMode === 'type' && (
              <div className="simple-landmark-box">
                <input
                  id={landmarkInputId}
                  type="text"
                  value={landmarkNote}
                  onChange={(e) => {
                    setLandmarkNote(e.target.value);
                    if (submissionError) setSubmissionError(null);
                  }}
                  placeholder={
                    serviceType === 'delivery'
                      ? 'Exact spot & item (e.g. Opposite pharmacy, small box)'
                      : 'Exact pickup spot / landmark (e.g. Opposite Shell, blue gate)'
                  }
                  className="guided-note-input"
                  maxLength={180}
                  aria-label="Exact pickup spot or landmark"
                />

                <div className="quick-chips-row" aria-label="Quick note options">
                  {QUICK_NOTE_CHIPS[serviceType].slice(0, 3).map((chip) => {
                    const active = isChipActive(chip);
                    return (
                      <button
                        key={chip}
                        type="button"
                        className={`quick-chip ${active ? 'active' : ''}`}
                        onClick={() => handleToggleQuickNote(chip)}
                        aria-pressed={active}
                      >
                        {active ? '✓ ' : '+ '}
                        {chip}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {orderMode === 'voice' && (
              <div className="voice-input-drawer">
                <Suspense
                  fallback={
                    <div style={{ padding: '1rem', textAlign: 'center', color: '#475569', fontSize: '0.9rem' }}>
                      Loading voice recorder...
                    </div>
                  }
                >
                  <VoiceRecorder
                    recorder={voiceRecorder}
                    serviceType={serviceType}
                    onSwitchToText={() => {
                      setOrderMode('type');
                      setVoiceTouched(false);
                    }}
                  />
                </Suspense>
                {voiceTouched && (!voiceRecorder.audioBlob || voiceRecorder.isRecording) && (
                  <div className="voice-validation-hint" role="alert">
                    {voiceRecorder.isRecording
                      ? 'Tap "Done" above to finish your voice note before submitting.'
                      : 'Tap "Tap to Record" above to record your voice request first.'}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Offline Queue Banner */}
          {pendingOfflineItems.length > 0 && (
            <div className="offline-queue-banner" role="status">
              <div className="offline-queue-info">
                <span aria-hidden="true">
                  <i className="fa-solid fa-wifi" />
                </span>
                <span>
                  <strong>{pendingOfflineItems.length}</strong> queued offline
                </span>
              </div>
              <button
                type="button"
                className="btn-sync-offline"
                onClick={handleSyncOffline}
                disabled={isSyncingOffline}
              >
                {isSyncingOffline ? 'Syncing...' : 'Sync Now'}
              </button>
            </div>
          )}

          {/* Offline Saved Notice */}
          {offlineNotice && (
            <div
              className="submission-error-alert"
              style={{ backgroundColor: '#ECFDF5', borderColor: '#34D399', color: '#065F46' }}
              role="status"
            >
              <span className="error-alert-icon" aria-hidden="true">
                <i className="fa-solid fa-floppy-disk" />
              </span>
              <div className="error-alert-content">
                <strong style={{ color: '#065F46' }}>Saved Offline</strong>
                <p style={{ color: '#047857' }}>{offlineNotice}</p>
              </div>
            </div>
          )}

          {/* Submission Error Banner */}
          {submissionError && (
            <div className="submission-error-alert" role="alert">
              <span className="error-alert-icon" aria-hidden="true">
                <i className="fa-solid fa-circle-exclamation" />
              </span>
              <div className="error-alert-content">
                <strong>Could not place request</strong>
                <p>{submissionError}</p>
              </div>
            </div>
          )}

          {/* Live Dispatch Progress Card */}
          {isSubmitting && (
            <div className="dispatch-progress-card" aria-live="polite">
              <div className="dispatch-progress-header">
                <div className="dispatch-radar-circle">
                  <div className="radar-ripple" />
                  <i className="fa-solid fa-satellite-dish" aria-hidden="true" />
                </div>
                <div className="dispatch-text-group">
                  <span className="dispatch-title">
                    {uploadPercentage !== null && uploadPercentage < 100
                      ? 'Uploading Voice Note'
                      : 'Sending to Nearby Riders'}
                  </span>
                  <span className="dispatch-sub">
                    {uploadPercentage !== null && uploadPercentage < 100
                      ? 'Almost done...'
                      : 'Connecting with local riders...'}
                  </span>
                </div>
                {uploadPercentage !== null && (
                  <span className="dispatch-percentage-badge">{uploadPercentage}%</span>
                )}
              </div>

              <div className="dispatch-progress-track">
                <div
                  className={`dispatch-progress-bar ${uploadPercentage === null ? 'indeterminate' : ''}`}
                  style={{ width: uploadPercentage !== null ? `${uploadPercentage}%` : '70%' }}
                />
              </div>
            </div>
          )}

          {/* 5. Submit Button */}
          <div className="submit-row">
            <button
              type="submit"
              disabled={isSubmitting}
              className={`btn-order-ride ${!isFormValid && !isSubmitting ? 'is-incomplete' : ''}`}
              aria-label={serviceType === 'delivery' ? 'Book Parcel Delivery' : 'Book Ride'}
              aria-busy={isSubmitting}
            >
              <span className="order-btn-motorcycle" aria-hidden="true">
                <i className={`fa-solid ${serviceType === 'delivery' ? 'fa-box' : 'fa-motorcycle'}`} style={{ fontSize: '1.35rem' }} />
              </span>

              <span className="order-btn-label">
                {isSubmitting
                  ? uploadPercentage !== null
                    ? `Uploading (${uploadPercentage}%)...`
                    : 'Submitting...'
                  : submissionError
                  ? 'Retry Order'
                  : isFareReady && fareLookup.amount != null
                  ? `${serviceType === 'delivery' ? 'Send Parcel' : 'Book Ride'} • GH₵ ${fareLookup.amount.toFixed(2)}`
                  : serviceType === 'delivery'
                  ? 'Order Delivery'
                  : 'Book Ride'}
              </span>

              <span className="order-btn-chevron" aria-hidden="true">
                <i className="fa-solid fa-chevron-right" />
              </span>
            </button>
          </div>

          {/* 6. Minimal Trust Footer + Support Links */}
          <div className="trust-badge-container">
            <div className="trust-badge-row">
              <span className="trust-shield-icon" aria-hidden="true">
                <i className="fa-solid fa-shield-halved" style={{ color: '#0B57D0' }} />
              </span>
              <span className="trust-badge-text">No Upfront Payment &bull; Pay Your Rider Directly</span>
            </div>
            <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '4px', textAlign: 'center' }}>
              Meyourm &bull; Kadjebi Local Dispatch
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '14px',
                marginTop: '8px',
                fontSize: '0.82rem',
                fontWeight: 600
              }}
            >
              <a
                href={getSupportTelLink()}
                style={{ color: '#063A9B', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
              >
                <i className="fa-solid fa-headset" aria-hidden="true" />
                <span>Call Support ({getSupportPhone()})</span>
              </a>
              <span style={{ color: '#CBD5E1' }}>•</span>
              <a
                href={getSupportWhatsAppLink('Hello Meyourm Support, I need help booking a ride.')}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#15803D', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
              >
                <i className="fa-brands fa-whatsapp" aria-hidden="true" />
                <span>WhatsApp Help</span>
              </a>
            </div>
            {onOpenFeedback && (
              <button
                type="button"
                onClick={onOpenFeedback}
                style={{
                  marginTop: '8px',
                  background: 'none',
                  border: 'none',
                  color: '#475569',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  textUnderlineOffset: '3px',
                  padding: '2px 6px'
                }}
              >
                Share your ride &amp; app experience
              </button>
            )}
          </div>

          <div className="accra-skyline-footer" aria-hidden="true" />
        </form>
      </div>
    </div>
  );
};
