import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { pricingService } from '../../services';
import { FareMatrixEditor } from '../../components/admin/FareMatrixEditor';
import type { PricingArea, AreaFare } from '../../types';
import './AdminPages.css';
import './AdminPricingPage.css';

export const AdminPricingPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'fares' | 'areas'>('fares');
  const [areas, setAreas] = useState<PricingArea[]>([]);
  const [fares, setFares] = useState<AreaFare[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Add Area form
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaZone, setNewAreaZone] = useState('Kadjebi Town');
  const [savingArea, setSavingArea] = useState(false);

  // Rider commission
  const [commissionInput, setCommissionInput] = useState('10');
  const [minFeeInput, setMinFeeInput] = useState('0.50');
  const [savingCommission, setSavingCommission] = useState(false);

  useEffect(() => {
    pricingService.getCommissionSettings().then((s) => {
      setCommissionInput(String(s.percent));
      setMinFeeInput(s.minFee.toFixed(2));
    });
  }, []);

  const handleSaveCommission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCommission) return;
    setFeedback(null);
    setSavingCommission(true);
    try {
      const res = await pricingService.updateCommissionSettings(
        Number(commissionInput),
        Number(minFeeInput)
      );
      setFeedback(
        res.success
          ? {
              type: 'success',
              message: `Commission saved: ${Number(commissionInput)}% (min GH₵ ${Number(minFeeInput).toFixed(2)}).`
            }
          : { type: 'error', message: res.error || 'Could not save commission.' }
      );
    } finally {
      setSavingCommission(false);
    }
  };

  const exampleFee = (fare: number) => {
    const pct = Number(commissionInput) || 0;
    const min = Number(minFeeInput) || 0;
    return Math.max(min, (fare * pct) / 100).toFixed(2);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [fetchedAreas, fetchedFares] = await Promise.all([
        pricingService.getAreas(true),
        pricingService.getAreaFares(true)
      ]);
      setAreas(fetchedAreas);
      setFares(fetchedFares);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeAreas = useMemo(() => areas.filter((a) => a.isActive), [areas]);

  const areasByZone = useMemo(() => {
    const groups: Record<string, PricingArea[]> = {};
    for (const a of areas) {
      const z = a.zone || 'General';
      if (!groups[z]) groups[z] = [];
      groups[z].push(a);
    }
    return groups;
  }, [areas]);

  const handleAddArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingArea) return;
    setFeedback(null);
    setSavingArea(true);
    try {
      const res = await pricingService.createArea({
        name: newAreaName,
        zone: newAreaZone,
        sortOrder: areas.length + 1
      });
      if (res.success) {
        setNewAreaName('');
        setFeedback({ type: 'success', message: `Added "${res.area?.name}".` });
        await loadData();
      } else {
        setFeedback({ type: 'error', message: res.error || 'Could not add area.' });
      }
    } finally {
      setSavingArea(false);
    }
  };

  const handleToggleAreaActive = async (area: PricingArea) => {
    setFeedback(null);
    const res = await pricingService.updateArea(area.id, { isActive: !area.isActive });
    if (res.success) {
      setFeedback({
        type: 'success',
        message: `"${area.name}" is now ${!area.isActive ? 'visible' : 'hidden'} to customers.`
      });
      await loadData();
    } else {
      setFeedback({ type: 'error', message: res.error || 'Could not update area.' });
    }
  };

  const handleDeleteArea = async (area: PricingArea) => {
    if (!window.confirm(`Delete "${area.name}"? Any route fares using this area will also be removed.`)) {
      return;
    }
    setFeedback(null);
    const res = await pricingService.deleteArea(area.id);
    if (res.success) {
      setFeedback({ type: 'success', message: `Deleted "${area.name}".` });
      await loadData();
    } else {
      setFeedback({ type: 'error', message: res.error || 'Could not delete area.' });
    }
  };

  return (
    <div className="pricing-page">
      {/* Header + Simple 2-Tab Switcher */}
      <div className="pricing-top-bar">
        <div className="pricing-heading-group">
          <h1 className="pricing-page-title">
            <span className="pricing-title-icon" aria-hidden="true">
              <i className="fa-solid fa-tags" />
            </span>
            <span>Areas &amp; Pricing</span>
          </h1>
          <p className="pricing-page-subtitle">
            Fixed booking &amp; parcel fares between locations.
          </p>
        </div>

        <div className="pricing-tab-switcher" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'fares'}
            className={`pricing-tab-btn ${activeTab === 'fares' ? 'active' : ''}`}
            onClick={() => setActiveTab('fares')}
          >
            <i className="fa-solid fa-route" aria-hidden="true" />
            <span>Route Fares</span>
            <span className="pricing-tab-count">{fares.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'areas'}
            className={`pricing-tab-btn ${activeTab === 'areas' ? 'active' : ''}`}
            onClick={() => setActiveTab('areas')}
          >
            <i className="fa-solid fa-map-location-dot" aria-hidden="true" />
            <span>Areas</span>
            <span className="pricing-tab-count">{areas.length}</span>
          </button>
        </div>
      </div>

      {/* Dismissible Feedback Toast */}
      {feedback && (
        <div className={`pricing-toast ${feedback.type}`} role="alert">
          <span className="pricing-toast-content">
            <i
              className={`fa-solid ${
                feedback.type === 'success' ? 'fa-circle-check' : 'fa-circle-exclamation'
              }`}
              aria-hidden="true"
            />
            <span>{feedback.message}</span>
          </span>
          <button
            type="button"
            className="pricing-toast-close"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss"
          >
            <i className="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* TAB 1: ROUTE FARES (MATRIX + BY ORIGIN + FILL BY ZONE + LIST) */}
      {activeTab === 'fares' && (
        <>
          <FareMatrixEditor
            areas={areas}
            fares={fares}
            loading={loading}
            commissionPercent={Number(commissionInput) || 0}
            minCommission={Number(minFeeInput) || 0}
            onRefresh={loadData}
            onFeedback={setFeedback}
          />

          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">
                  <i className="fa-solid fa-percent pricing-section-icon" aria-hidden="true" />
                  <span>Rider Commission</span>
                </h2>
                <p className="pricing-surface-hint">
                  Taken from the rider's wallet when they accept a ride.
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveCommission}>
              <div className="pricing-form-grid">
                <div className="pricing-field">
                  <label className="pricing-label">
                    <i className="fa-solid fa-chart-pie pricing-label-icon" aria-hidden="true" />
                    <span>Commission (%)</span>
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="50"
                    value={commissionInput}
                    onChange={(e) => setCommissionInput(e.target.value)}
                    className="pricing-input"
                    required
                  />
                </div>
                <div className="pricing-field">
                  <label className="pricing-label">
                    <i className="fa-solid fa-coins pricing-label-icon" aria-hidden="true" />
                    <span>Minimum Fee</span>
                  </label>
                  <div className="pricing-currency-wrap">
                    <span className="pricing-currency-prefix">GH₵</span>
                    <input
                      type="number"
                      step="0.10"
                      min="0"
                      value={minFeeInput}
                      onChange={(e) => setMinFeeInput(e.target.value)}
                      className="pricing-input"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="pricing-form-footer">
                <span className="pricing-surface-hint" style={{ margin: 0 }}>
                  <i className="fa-solid fa-circle-info pricing-label-icon" aria-hidden="true" />
                  GH₵ 5 ride → fee GH₵ {exampleFee(5)} • GH₵ 20 ride → fee GH₵ {exampleFee(20)}
                </span>
                <button type="submit" className="pricing-primary-btn" disabled={savingCommission}>
                  <i
                    className={`fa-solid ${savingCommission ? 'fa-spinner fa-spin' : 'fa-floppy-disk'}`}
                    aria-hidden="true"
                  />
                  <span>{savingCommission ? 'Saving...' : 'Save Commission'}</span>
                </button>
              </div>
            </form>
          </section>
        </>
      )}

      {/* TAB 2: AREAS */}
      {activeTab === 'areas' && (
        <>
          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">
                  <i className="fa-solid fa-location-dot pricing-section-icon" aria-hidden="true" />
                  <span>Add New Area</span>
                </h2>
                <p className="pricing-surface-hint">
                  Shown to customers when booking.
                </p>
              </div>
            </div>

            <form onSubmit={handleAddArea}>
              <div className="pricing-form-grid">
                <div className="pricing-field">
                  <label className="pricing-label">
                    <i className="fa-solid fa-map-pin pricing-label-icon" aria-hidden="true" />
                    <span>Area Name</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Kadjebi Market"
                    value={newAreaName}
                    onChange={(e) => setNewAreaName(e.target.value)}
                    className="pricing-input"
                    required
                  />
                </div>

                <div className="pricing-field">
                  <label className="pricing-label">
                    <i className="fa-solid fa-layer-group pricing-label-icon" aria-hidden="true" />
                    <span>Zone / Group</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Kadjebi Town"
                    value={newAreaZone}
                    onChange={(e) => setNewAreaZone(e.target.value)}
                    className="pricing-input"
                  />
                </div>

                <div className="pricing-field" style={{ justifyContent: 'flex-end' }}>
                  <button type="submit" className="pricing-primary-btn" disabled={savingArea}>
                    <i
                      className={`fa-solid ${savingArea ? 'fa-spinner fa-spin' : 'fa-plus'}`}
                      aria-hidden="true"
                    />
                    <span>{savingArea ? 'Adding...' : 'Add Area'}</span>
                  </button>
                </div>
              </div>
            </form>
          </section>

          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">
                  <i className="fa-solid fa-layer-group pricing-section-icon" aria-hidden="true" />
                  <span>All Areas</span>
                </h2>
                <p className="pricing-surface-hint">
                  {activeAreas.length} active of {areas.length} total
                </p>
              </div>
            </div>

            {Object.keys(areasByZone).length === 0 ? (
              <div className="pricing-empty">
                <i className="fa-solid fa-map-location-dot pricing-empty-icon" aria-hidden="true" />
                <p className="pricing-empty-title">No areas yet</p>
                <p className="pricing-empty-sub">Add your first area above.</p>
              </div>
            ) : (
              Object.entries(areasByZone).map(([zone, zoneAreas]) => (
                <div key={zone} className="pricing-zone-section">
                  <h3 className="pricing-zone-title">
                    <i className="fa-solid fa-location-crosshairs" aria-hidden="true" />
                    <span>{zone}</span>
                  </h3>
                  <div className="pricing-areas-grid">
                    {zoneAreas.map((area) => (
                      <div
                        key={area.id}
                        className={`pricing-area-card ${area.isActive ? '' : 'inactive'}`}
                      >
                        <div className="pricing-area-left">
                          <span
                            className="pricing-status-dot"
                            title={area.isActive ? 'Active' : 'Hidden'}
                          />
                          <span className="pricing-area-name" title={area.name}>
                            {area.name}
                          </span>
                        </div>
                        <div className="pricing-row-actions">
                          <button
                            type="button"
                            className="pricing-ghost-btn pricing-icon-btn"
                            onClick={() => handleToggleAreaActive(area)}
                          >
                            <i
                              className={`fa-regular ${area.isActive ? 'fa-eye-slash' : 'fa-eye'}`}
                              aria-hidden="true"
                            />
                            <span>{area.isActive ? 'Hide' : 'Show'}</span>
                          </button>
                          <button
                            type="button"
                            className="pricing-ghost-btn danger"
                            onClick={() => handleDeleteArea(area)}
                            aria-label={`Delete ${area.name}`}
                            title={`Delete ${area.name}`}
                          >
                            <i className="fa-solid fa-trash-can" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>
        </>
      )}
    </div>
  );
};
