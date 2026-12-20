import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { pricingService } from '../../services';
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

  // Add / Edit Route Fare form
  const [fromAreaId, setFromAreaId] = useState('');
  const [toAreaId, setToAreaId] = useState('');
  const [rideFareInput, setRideFareInput] = useState('');
  const [parcelFareInput, setParcelFareInput] = useState('');
  const [bidirectional, setBidirectional] = useState(true);
  const [savingFare, setSavingFare] = useState(false);

  // Search filter
  const [fareSearch, setFareSearch] = useState('');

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
          ? { type: 'success', message: `Commission saved: ${Number(commissionInput)}% (min GH₵ ${Number(minFeeInput).toFixed(2)}).` }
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

  const areaNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of areas) {
      map[a.id] = a.name;
    }
    return map;
  }, [areas]);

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

  const filteredFares = useMemo(() => {
    const q = fareSearch.trim().toLowerCase();
    if (!q) return fares;
    return fares.filter((f) => {
      const fromName = (areaNameById[f.fromAreaId] || '').toLowerCase();
      const toName = (areaNameById[f.toAreaId] || '').toLowerCase();
      return fromName.includes(q) || toName.includes(q);
    });
  }, [fares, fareSearch, areaNameById]);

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

  const handleSaveFare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingFare) return;
    setFeedback(null);
    setSavingFare(true);
    try {
      const res = await pricingService.upsertAreaFare({
        fromAreaId,
        toAreaId,
        rideFare: Number(rideFareInput),
        parcelFare: parcelFareInput.trim() ? Number(parcelFareInput) : null,
        bidirectional
      });
      if (res.success) {
        const fromName = areaNameById[fromAreaId] || 'Origin';
        const toName = areaNameById[toAreaId] || 'Destination';
        setFeedback({
          type: 'success',
          message: `Saved GH₵ ${Number(rideFareInput).toFixed(2)} for ${fromName} ${bidirectional && fromAreaId !== toAreaId ? '↔' : '→'} ${toName}.`
        });
        setRideFareInput('');
        setParcelFareInput('');
        await loadData();
      } else {
        setFeedback({ type: 'error', message: res.error || 'Could not save fare.' });
      }
    } finally {
      setSavingFare(false);
    }
  };

  const handleEditFare = (fare: AreaFare) => {
    setActiveTab('fares');
    setFromAreaId(fare.fromAreaId);
    setToAreaId(fare.toAreaId);
    setRideFareInput(String(fare.rideFare));
    setParcelFareInput(fare.parcelFare != null ? String(fare.parcelFare) : '');
    setBidirectional(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteFare = async (fare: AreaFare) => {
    const label = `${areaNameById[fare.fromAreaId] || '?'} → ${areaNameById[fare.toAreaId] || '?'}`;
    if (!window.confirm(`Remove route fare for ${label}?`)) return;
    setFeedback(null);
    const res = await pricingService.deleteAreaFare(fare.id);
    if (res.success) {
      setFeedback({ type: 'success', message: `Removed ${label}.` });
      await loadData();
    } else {
      setFeedback({ type: 'error', message: res.error || 'Could not delete fare.' });
    }
  };

  return (
    <div className="pricing-page">
      {/* Header + Simple 2-Tab Switcher */}
      <div className="pricing-top-bar">
        <div className="pricing-heading-group">
          <h1 className="pricing-page-title">Areas &amp; Pricing</h1>
          <p className="pricing-page-subtitle">
            Fixed fares between areas.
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
            <span>Areas</span>
            <span className="pricing-tab-count">{areas.length}</span>
          </button>
        </div>
      </div>

      {/* Dismissible Feedback Toast */}
      {feedback && (
        <div className={`pricing-toast ${feedback.type}`} role="alert">
          <span>
            {feedback.type === 'success' ? '✓ ' : '! '}
            {feedback.message}
          </span>
          <button
            type="button"
            className="pricing-toast-close"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      {/* TAB 1: ROUTE FARES */}
      {activeTab === 'fares' && (
        <>
          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">Rider Commission</h2>
                <p className="pricing-surface-hint">
                  Taken from the rider's wallet when they accept a ride.
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveCommission}>
              <div className="pricing-form-grid">
                <div className="pricing-field">
                  <label className="pricing-label">Commission (%)</label>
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
                  <label className="pricing-label">Minimum Fee</label>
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
                  GH₵ 5 ride → fee GH₵ {exampleFee(5)} • GH₵ 20 ride → fee GH₵ {exampleFee(20)}
                </span>
                <button type="submit" className="pricing-primary-btn" disabled={savingCommission}>
                  {savingCommission ? 'Saving...' : 'Save Commission'}
                </button>
              </div>
            </form>
          </section>

          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">Set a Route Fare</h2>
                <p className="pricing-surface-hint">
                  Choose two areas and a price.
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveFare}>
              <div className="pricing-form-grid">
                <div className="pricing-field">
                  <label className="pricing-label">From Area</label>
                  <select
                    className="pricing-select"
                    value={fromAreaId}
                    onChange={(e) => setFromAreaId(e.target.value)}
                    required
                  >
                    <option value="">Select pickup area</option>
                    {activeAreas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pricing-field">
                  <label className="pricing-label">To Area</label>
                  <select
                    className="pricing-select"
                    value={toAreaId}
                    onChange={(e) => setToAreaId(e.target.value)}
                    required
                  >
                    <option value="">Select destination area</option>
                    {activeAreas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pricing-field">
                  <label className="pricing-label">Ride Fare</label>
                  <div className="pricing-currency-wrap">
                    <span className="pricing-currency-prefix">GH₵</span>
                    <input
                      type="number"
                      step="0.50"
                      min="1"
                      placeholder="10.00"
                      value={rideFareInput}
                      onChange={(e) => setRideFareInput(e.target.value)}
                      className="pricing-input"
                      required
                    />
                  </div>
                </div>

                <div className="pricing-field">
                  <label className="pricing-label">Parcel Fare (Optional)</label>
                  <div className="pricing-currency-wrap">
                    <span className="pricing-currency-prefix">GH₵</span>
                    <input
                      type="number"
                      step="0.50"
                      min="1"
                      placeholder="Same as ride"
                      value={parcelFareInput}
                      onChange={(e) => setParcelFareInput(e.target.value)}
                      className="pricing-input"
                    />
                  </div>
                </div>
              </div>

              <div className="pricing-form-footer">
                <label className="pricing-checkbox-pill">
                  <input
                    type="checkbox"
                    checked={bidirectional}
                    onChange={(e) => setBidirectional(e.target.checked)}
                  />
                  <span>Apply both ways (From ↔ To)</span>
                </label>

                <button type="submit" className="pricing-primary-btn" disabled={savingFare}>
                  {savingFare ? 'Saving...' : 'Save Fare'}
                </button>
              </div>
            </form>
          </section>

          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">Saved Routes</h2>
                <p className="pricing-surface-hint">
                  {fares.length} {fares.length === 1 ? 'route' : 'routes'} configured
                </p>
              </div>

              <div className="pricing-search-box">
                <i className="fa-solid fa-magnifying-glass" />
                <input
                  type="search"
                  placeholder="Filter by area..."
                  value={fareSearch}
                  onChange={(e) => setFareSearch(e.target.value)}
                  className="pricing-input"
                />
              </div>
            </div>

            {loading ? (
              <div className="pricing-empty">
                <p className="pricing-empty-sub">Loading route fares...</p>
              </div>
            ) : filteredFares.length === 0 ? (
              <div className="pricing-empty">
                <p className="pricing-empty-title">No route fares yet</p>
                <p className="pricing-empty-sub">
                  Add a route above.
                </p>
              </div>
            ) : (
              <div className="pricing-routes-list">
                {filteredFares.map((fare) => (
                  <div key={fare.id} className="pricing-route-row">
                    <div className="pricing-route-endpoints">
                      <span>{areaNameById[fare.fromAreaId] || 'Area'}</span>
                      <span className="pricing-route-arrow">→</span>
                      <span>{areaNameById[fare.toAreaId] || 'Area'}</span>
                    </div>

                    <div className="pricing-route-meta">
                      <span className="pricing-fare-chip">
                        🛵 GH₵ {fare.rideFare.toFixed(2)}
                      </span>
                      {fare.parcelFare != null && (
                        <span className="pricing-fare-chip parcel">
                          📦 GH₵ {fare.parcelFare.toFixed(2)}
                        </span>
                      )}
                      <div className="pricing-row-actions">
                        <button
                          type="button"
                          className="pricing-ghost-btn"
                          onClick={() => handleEditFare(fare)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="pricing-ghost-btn danger"
                          onClick={() => handleDeleteFare(fare)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 2: AREAS */}
      {activeTab === 'areas' && (
        <>
          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">Add New Area</h2>
                <p className="pricing-surface-hint">
                  Shown to customers when booking.
                </p>
              </div>
            </div>

            <form onSubmit={handleAddArea}>
              <div className="pricing-form-grid">
                <div className="pricing-field">
                  <label className="pricing-label">Area Name</label>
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
                  <label className="pricing-label">Zone / Group</label>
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
                    {savingArea ? 'Adding...' : '+ Add Area'}
                  </button>
                </div>
              </div>
            </form>
          </section>

          <section className="pricing-surface">
            <div className="pricing-surface-head">
              <div>
                <h2 className="pricing-surface-title">All Areas</h2>
                <p className="pricing-surface-hint">
                  {activeAreas.length} active of {areas.length} total
                </p>
              </div>
            </div>

            {Object.keys(areasByZone).length === 0 ? (
              <div className="pricing-empty">
                <p className="pricing-empty-title">No areas yet</p>
                <p className="pricing-empty-sub">Add your first area above.</p>
              </div>
            ) : (
              Object.entries(areasByZone).map(([zone, zoneAreas]) => (
                <div key={zone} className="pricing-zone-section">
                  <h3 className="pricing-zone-title">{zone}</h3>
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
                            className="pricing-ghost-btn"
                            onClick={() => handleToggleAreaActive(area)}
                          >
                            {area.isActive ? 'Hide' : 'Show'}
                          </button>
                          <button
                            type="button"
                            className="pricing-ghost-btn danger"
                            onClick={() => handleDeleteArea(area)}
                          >
                            ✕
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
