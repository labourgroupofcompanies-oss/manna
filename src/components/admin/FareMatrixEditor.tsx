import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { pricingService } from '../../services';
import { exportPricingPdf } from '../../utils/exportPricingPdf';
import type { PricingArea, AreaFare } from '../../types';

type ViewMode = 'matrix' | 'origin' | 'list';
type ChannelMode = 'ride' | 'parcel';

interface DraftFare {
  ride: string;
  parcel: string;
}

interface FareMatrixEditorProps {
  areas: PricingArea[];
  fares: AreaFare[];
  loading: boolean;
  commissionPercent?: number;
  minCommission?: number;
  onRefresh: () => Promise<void>;
  onFeedback: (feedback: { type: 'success' | 'error'; message: string } | null) => void;
}

function pairKey(fromId: string, toId: string): string {
  return `${fromId}:${toId}`;
}

function zonePairKey(zoneA: string, zoneB: string): string {
  return [zoneA, zoneB].sort((a, b) => a.localeCompare(b)).join('|||');
}

function sanitizeDecimal(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) return cleaned;
  const intPart = cleaned.slice(0, dotIdx);
  const decPart = cleaned.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
  return `${intPart}.${decPart}`;
}

function formatPriceInput(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');
}

function normalizePriceCompare(str: string): string {
  const trimmed = str.trim();
  if (!trimmed) return '';
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return trimmed;
  return (Math.round(num * 100) / 100).toFixed(2);
}

function shortAreaLabel(name: string): string {
  return name
    .replace(/\bJunction\b/gi, 'Jct')
    .replace(/\bMain Lorry Station\b/gi, 'Main Lorry');
}

export const FareMatrixEditor: React.FC<FareMatrixEditorProps> = ({
  areas,
  fares,
  loading,
  commissionPercent,
  minCommission,
  onRefresh,
  onFeedback
}) => {
  // Auto-pick the friendliest default view for the current screen size
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 768 ? 'origin' : 'matrix'
  );
  const [channelMode, setChannelMode] = useState<ChannelMode>('ride');
  const [symmetrical, setSymmetrical] = useState(true);
  const [zoneFilter, setZoneFilter] = useState<string>('ALL');
  const [selectedOriginId, setSelectedOriginId] = useState<string>('');
  const [onlyMissingOrigin, setOnlyMissingOrigin] = useState(false);
  const [listSearch, setListSearch] = useState('');

  // Zone bulk-fill panel
  const [showZoneFill, setShowZoneFill] = useState(false);
  const [onlyFillMissing, setOnlyFillMissing] = useState(true);
  const [zoneDefaults, setZoneDefaults] = useState<Record<string, DraftFare>>({});

  // Draft edits keyed by "fromAreaId:toAreaId"
  const [drafts, setDrafts] = useState<Record<string, DraftFare>>({});
  const [saving, setSaving] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Hover crosshair for Matrix view
  const [activeCell, setActiveCell] = useState<{ rowId: string; colId: string } | null>(null);

  // Active areas grouped & ordered by zone so matrix stays visually clustered
  const { activeAreas, zoneNames, zoneGroups } = useMemo(() => {
    const active = areas.filter((a) => a.isActive);
    const groupsMap = new Map<string, PricingArea[]>();
    for (const a of active) {
      const z = (a.zone || 'General').trim() || 'General';
      const list = groupsMap.get(z) || [];
      list.push(a);
      groupsMap.set(z, list);
    }
    const groups = Array.from(groupsMap.entries()).map(([zone, items]) => ({
      zone,
      items
    }));
    const ordered = groups.flatMap((g) => g.items);
    return {
      activeAreas: ordered,
      zoneNames: groups.map((g) => g.zone),
      zoneGroups: groups
    };
  }, [areas]);

  const areaById = useMemo(() => {
    const map: Record<string, PricingArea> = {};
    for (const a of areas) map[a.id] = a;
    return map;
  }, [areas]);

  // Keep a valid selected origin area for By Origin mode
  useEffect(() => {
    if (!activeAreas.length) return;
    if (!selectedOriginId || !activeAreas.some((a) => a.id === selectedOriginId)) {
      setSelectedOriginId(activeAreas[0].id);
    }
  }, [activeAreas, selectedOriginId]);

  // Fast lookup map of saved DB fares
  const savedFaresMap = useMemo(() => {
    const map: Record<string, AreaFare> = {};
    for (const f of fares) {
      if (f.isActive) {
        map[pairKey(f.fromAreaId, f.toAreaId)] = f;
      }
    }
    return map;
  }, [fares]);

  // Read current effective string values (draft overrides saved)
  const getSavedStrings = useCallback(
    (fromId: string, toId: string): DraftFare => {
      const saved = savedFaresMap[pairKey(fromId, toId)];
      if (!saved) return { ride: '', parcel: '' };
      return {
        ride: formatPriceInput(saved.rideFare),
        parcel: saved.parcelFare != null ? formatPriceInput(saved.parcelFare) : ''
      };
    },
    [savedFaresMap]
  );

  const getCellValues = useCallback(
    (fromId: string, toId: string): DraftFare => {
      const key = pairKey(fromId, toId);
      if (drafts[key]) return drafts[key];
      return getSavedStrings(fromId, toId);
    },
    [drafts, getSavedStrings]
  );

  const isCellDirty = useCallback(
    (fromId: string, toId: string): boolean => {
      const draft = drafts[pairKey(fromId, toId)];
      if (!draft) return false;
      const saved = getSavedStrings(fromId, toId);
      return (
        normalizePriceCompare(draft.ride) !== normalizePriceCompare(saved.ride) ||
        normalizePriceCompare(draft.parcel) !== normalizePriceCompare(saved.parcel)
      );
    },
    [drafts, getSavedStrings]
  );

  const isChannelDirty = useCallback(
    (fromId: string, toId: string, channel: ChannelMode): boolean => {
      const draft = drafts[pairKey(fromId, toId)];
      if (!draft) return false;
      const saved = getSavedStrings(fromId, toId);
      return normalizePriceCompare(draft[channel]) !== normalizePriceCompare(saved[channel]);
    },
    [drafts, getSavedStrings]
  );

  // Update a single channel value for a route (and mirror to B->A if symmetrical is ON)
  const handleCellChange = useCallback(
    (fromId: string, toId: string, channel: ChannelMode, rawValue: string) => {
      const value = sanitizeDecimal(rawValue);
      setDrafts((prev) => {
        const next = { ...prev };
        const fwdKey = pairKey(fromId, toId);
        const currentFwd = prev[fwdKey] || getSavedStrings(fromId, toId);
        const updatedFwd: DraftFare = {
          ...currentFwd,
          [channel]: value
        };

        const savedFwd = getSavedStrings(fromId, toId);
        const fwdMatchesSaved =
          normalizePriceCompare(updatedFwd.ride) === normalizePriceCompare(savedFwd.ride) &&
          normalizePriceCompare(updatedFwd.parcel) === normalizePriceCompare(savedFwd.parcel);

        if (fwdMatchesSaved) {
          delete next[fwdKey];
        } else {
          next[fwdKey] = updatedFwd;
        }

        if (symmetrical && fromId !== toId) {
          const revKey = pairKey(toId, fromId);
          const savedRev = getSavedStrings(toId, fromId);
          const revMatchesSaved =
            normalizePriceCompare(updatedFwd.ride) === normalizePriceCompare(savedRev.ride) &&
            normalizePriceCompare(updatedFwd.parcel) === normalizePriceCompare(savedRev.parcel);

          if (revMatchesSaved) {
            delete next[revKey];
          } else {
            next[revKey] = { ...updatedFwd };
          }
        }

        return next;
      });
    },
    [getSavedStrings, symmetrical]
  );

  // All dirty keys ready to be persisted
  const dirtyEntries = useMemo(() => {
    const entries: Array<{
      key: string;
      fromId: string;
      toId: string;
      ride: string;
      parcel: string;
    }> = [];
    for (const [key, value] of Object.entries(drafts)) {
      const [fromId, toId] = key.split(':');
      if (fromId && toId && isCellDirty(fromId, toId)) {
        entries.push({ key, fromId, toId, ride: value.ride, parcel: value.parcel });
      }
    }
    return entries;
  }, [drafts, isCellDirty]);

  // Unique zone pairs for Fill by Zone helper
  const zonePairs = useMemo(() => {
    const pairs: Array<{ key: string; zoneA: string; zoneB: string; label: string }> = [];
    for (let i = 0; i < zoneNames.length; i++) {
      for (let j = i; j < zoneNames.length; j++) {
        const zoneA = zoneNames[i];
        const zoneB = zoneNames[j];
        const key = zonePairKey(zoneA, zoneB);
        pairs.push({
          key,
          zoneA,
          zoneB,
          label: zoneA === zoneB ? `Within ${zoneA}` : `${zoneA} ↔ ${zoneB}`
        });
      }
    }
    return pairs;
  }, [zoneNames]);

  // Coverage stats (non-self routes)
  const coverage = useMemo(() => {
    let priced = 0;
    let total = 0;
    let parcelOverrides = 0;

    if (symmetrical) {
      for (let i = 0; i < activeAreas.length; i++) {
        for (let j = i + 1; j < activeAreas.length; j++) {
          total++;
          const a = activeAreas[i].id;
          const b = activeAreas[j].id;
          const fwd = getCellValues(a, b);
          const rev = getCellValues(b, a);
          const hasRide = Boolean(fwd.ride.trim() || rev.ride.trim());
          if (hasRide) priced++;
          if (fwd.parcel.trim() || rev.parcel.trim()) parcelOverrides++;
        }
      }
    } else {
      for (const from of activeAreas) {
        for (const to of activeAreas) {
          if (from.id === to.id) continue;
          total++;
          const val = getCellValues(from.id, to.id);
          if (val.ride.trim()) priced++;
          if (val.parcel.trim()) parcelOverrides++;
        }
      }
    }

    const missing = Math.max(0, total - priced);
    const pct = total > 0 ? Math.round((priced / total) * 100) : 0;
    return { priced, total, missing, pct, parcelOverrides };
  }, [activeAreas, getCellValues, symmetrical]);

  // Missing count per origin area (for By Origin selector badges)
  const missingByOriginId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const from of activeAreas) {
      let count = 0;
      for (const to of activeAreas) {
        if (from.id === to.id) continue;
        const val = getCellValues(from.id, to.id);
        if (!val.ride.trim()) count++;
      }
      map[from.id] = count;
    }
    return map;
  }, [activeAreas, getCellValues]);

  // Filtered rows for Matrix view
  const matrixRows = useMemo(() => {
    if (zoneFilter === 'ALL') return activeAreas;
    return activeAreas.filter((a) => (a.zone || 'General').trim() === zoneFilter);
  }, [activeAreas, zoneFilter]);

  // Destinations for By Origin view
  const originDestinations = useMemo(() => {
    if (!selectedOriginId) return [];
    const others = activeAreas.filter((a) => a.id !== selectedOriginId);
    if (!onlyMissingOrigin) return others;
    return others.filter((to) => {
      const val = getCellValues(selectedOriginId, to.id);
      return !val.ride.trim();
    });
  }, [activeAreas, selectedOriginId, onlyMissingOrigin, getCellValues]);

  // Filtered rows for List view
  const filteredFares = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return fares;
    return fares.filter((f) => {
      const fromName = (areaById[f.fromAreaId]?.name || '').toLowerCase();
      const toName = (areaById[f.toAreaId]?.name || '').toLowerCase();
      return fromName.includes(q) || toName.includes(q);
    });
  }, [fares, listSearch, areaById]);

  // Apply Zone defaults into draft state
  const handleApplyZoneDefaults = () => {
    onFeedback(null);
    const activeDefaults = zonePairs.filter((zp) => {
      const d = zoneDefaults[zp.key];
      return d && d.ride.trim() !== '';
    });

    if (!activeDefaults.length) {
      onFeedback({
        type: 'error',
        message: 'Enter at least one Booking (Ride) price in Fill by Zone first.'
      });
      return;
    }

    for (const zp of activeDefaults) {
      const d = zoneDefaults[zp.key];
      const rideNum = Number(d.ride);
      if (!Number.isFinite(rideNum) || rideNum <= 0) {
        onFeedback({
          type: 'error',
          message: `Booking price for "${zp.label}" must be greater than 0.`
        });
        return;
      }
      if (d.parcel.trim()) {
        const parcelNum = Number(d.parcel);
        if (!Number.isFinite(parcelNum) || parcelNum <= 0) {
          onFeedback({
            type: 'error',
            message: `Parcel price for "${zp.label}" must be greater than 0.`
          });
          return;
        }
      }
    }

    let filledCount = 0;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const from of activeAreas) {
        for (const to of activeAreas) {
          if (from.id === to.id) continue;
          const zKey = zonePairKey(
            (from.zone || 'General').trim() || 'General',
            (to.zone || 'General').trim() || 'General'
          );
          const def = zoneDefaults[zKey];
          if (!def || !def.ride.trim()) continue;

          const key = pairKey(from.id, to.id);
          const current = next[key] || getSavedStrings(from.id, to.id);

          if (onlyFillMissing && current.ride.trim()) {
            continue;
          }

          next[key] = {
            ride: def.ride.trim(),
            parcel: def.parcel.trim()
          };
          filledCount++;
        }
      }
      return next;
    });

    if (filledCount === 0) {
      onFeedback({
        type: 'success',
        message: 'No routes were updated — uncheck "Only fill missing" to overwrite existing prices.'
      });
    } else {
      onFeedback({
        type: 'success',
        message: `Filled ${filledCount} route directions into your draft. Review and click Save Changes.`
      });
      setShowZoneFill(false);
    }
  };

  // Validate and save all dirty changes in one batch
  const handleSaveChanges = async () => {
    if (saving || !dirtyEntries.length) return;
    onFeedback(null);

    const payload: Array<{
      fromAreaId: string;
      toAreaId: string;
      rideFare: number;
      parcelFare: number | null;
    }> = [];

    for (const entry of dirtyEntries) {
      const fromName = areaById[entry.fromId]?.name || 'Origin';
      const toName = areaById[entry.toId]?.name || 'Destination';
      const rideStr = entry.ride.trim();
      const parcelStr = entry.parcel.trim();

      if (!rideStr) {
        const hadSaved = Boolean(savedFaresMap[entry.key]);
        onFeedback({
          type: 'error',
          message: hadSaved
            ? `Cannot save blank Booking price for ${fromName} → ${toName}. Enter a price or use Delete to remove the route.`
            : `Enter a Booking (Ride) price for ${fromName} → ${toName} before setting a Parcel price.`
        });
        return;
      }

      const rideNum = Number(rideStr);
      if (!Number.isFinite(rideNum) || rideNum <= 0) {
        onFeedback({
          type: 'error',
          message: `Booking price for ${fromName} → ${toName} must be greater than 0.`
        });
        return;
      }

      let parcelNum: number | null = null;
      if (parcelStr) {
        const parsed = Number(parcelStr);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          onFeedback({
            type: 'error',
            message: `Parcel price for ${fromName} → ${toName} must be greater than 0 (or leave blank to match booking price).`
          });
          return;
        }
        parcelNum = parsed;
      }

      payload.push({
        fromAreaId: entry.fromId,
        toAreaId: entry.toId,
        rideFare: rideNum,
        parcelFare: parcelNum
      });
    }

    setSaving(true);
    try {
      const res = await pricingService.bulkUpsertAreaFares(payload);
      if (res.success) {
        setDrafts({});
        await onRefresh();
        onFeedback({
          type: 'success',
          message: `Saved ${res.count} route ${res.count === 1 ? 'fare' : 'fares'}.`
        });
      } else {
        onFeedback({
          type: 'error',
          message: res.error || 'Could not save route fares.'
        });
      }
    } finally {
      setSaving(false);
    }
  };

  // Delete an existing route fare (and optionally its reverse pair if symmetrical is ON)
  const handleDeleteRoute = async (fromId: string, toId: string) => {
    const fromName = areaById[fromId]?.name || 'Area';
    const toName = areaById[toId]?.name || 'Area';
    const removeReverse = symmetrical && fromId !== toId;
    const label = removeReverse ? `${fromName} ↔ ${toName}` : `${fromName} → ${toName}`;
    if (!window.confirm(`Remove saved fare for ${label}?`)) return;

    onFeedback(null);
    const fwd = savedFaresMap[pairKey(fromId, toId)];
    const rev = removeReverse ? savedFaresMap[pairKey(toId, fromId)] : undefined;

    const toDelete = [fwd?.id, rev?.id].filter((id): id is string => Boolean(id));
    if (!toDelete.length) return;

    for (const id of toDelete) {
      const res = await pricingService.deleteAreaFare(id);
      if (!res.success) {
        onFeedback({ type: 'error', message: res.error || 'Could not remove fare.' });
        return;
      }
    }

    setDrafts((prev) => {
      const next = { ...prev };
      delete next[pairKey(fromId, toId)];
      if (removeReverse) delete next[pairKey(toId, fromId)];
      return next;
    });

    await onRefresh();
    onFeedback({ type: 'success', message: `Removed fare for ${label}.` });
  };

  // Export live pricing sheet (saved + valid draft edits) as a formatted PDF
  const handleDownloadPdf = async () => {
    if (exportingPdf) return;
    onFeedback(null);
    setExportingPdf(true);
    try {
      const mergedFaresMap = new Map<string, AreaFare>();
      for (const f of fares) {
        if (f.isActive) {
          mergedFaresMap.set(pairKey(f.fromAreaId, f.toAreaId), f);
        }
      }
      const nowIso = new Date().toISOString();
      for (const entry of dirtyEntries) {
        const rideNum = Number(entry.ride.trim());
        if (!Number.isFinite(rideNum) || rideNum <= 0) continue;
        const parcelTrimmed = entry.parcel.trim();
        const parcelNum =
          parcelTrimmed && Number.isFinite(Number(parcelTrimmed)) && Number(parcelTrimmed) > 0
            ? Number(parcelTrimmed)
            : null;
        mergedFaresMap.set(pairKey(entry.fromId, entry.toId), {
          id: `draft-${entry.key}`,
          fromAreaId: entry.fromId,
          toAreaId: entry.toId,
          rideFare: rideNum,
          parcelFare: parcelNum,
          isActive: true,
          createdAt: nowIso,
          updatedAt: nowIso
        });
      }

      const { filename } = await exportPricingPdf({
        areas,
        fares: Array.from(mergedFaresMap.values()),
        symmetrical,
        commissionPercent,
        minCommission,
        hasUnsavedChanges: dirtyEntries.length > 0
      });

      onFeedback({
        type: 'success',
        message: `Downloaded ${filename}`
      });
    } catch {
      onFeedback({
        type: 'error',
        message: 'Could not generate the PDF right now. Please try again.'
      });
    } finally {
      setExportingPdf(false);
    }
  };

  // Excel-like keyboard navigation in the Matrix
  const handleMatrixKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number
  ) => {
    let targetRow = rowIdx;
    let targetCol = colIdx;

    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      targetRow = Math.min(matrixRows.length - 1, rowIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      targetRow = Math.max(0, rowIdx - 1);
    } else {
      return;
    }

    const nextInput = document.querySelector<HTMLInputElement>(
      `input[data-matrix-row="${targetRow}"][data-matrix-col="${targetCol}"]`
    );
    if (nextInput) {
      nextInput.focus();
      nextInput.select();
    }
  };

  const selectedOrigin = selectedOriginId ? areaById[selectedOriginId] : undefined;

  if (loading) {
    return (
      <section className="pricing-surface">
        <div className="pricing-empty">
          <i className="fa-solid fa-spinner fa-spin pricing-empty-icon" aria-hidden="true" />
          <p className="pricing-empty-sub">Loading areas and route fares...</p>
        </div>
      </section>
    );
  }

  if (activeAreas.length < 2) {
    return (
      <section className="pricing-surface">
        <div className="pricing-empty">
          <i className="fa-solid fa-map-location-dot pricing-empty-icon" aria-hidden="true" />
          <p className="pricing-empty-title">Add at least 2 active areas</p>
          <p className="pricing-empty-sub">
            Switch to the <strong>Areas</strong> tab to add your pickup and drop-off locations.
          </p>
        </div>
      </section>
    );
  }

  return (
    <div className="fare-editor-stack">
      <section className="pricing-surface fare-editor-surface">
        {/* Row 1: Slim Coverage Status + Quick Actions */}
        <div className="fare-top-strip">
          <div className="fare-coverage-inline">
            <span className="fare-coverage-stat">
              <strong>{coverage.priced}</strong>
              <span className="fare-coverage-sep">/</span>
              {coverage.total} priced
            </span>
            <div className="fare-progress-track" aria-hidden="true">
              <div className="fare-progress-fill" style={{ width: `${coverage.pct}%` }} />
            </div>
            {coverage.missing > 0 ? (
              <span className="fare-pill missing">{coverage.missing} missing</span>
            ) : (
              <span className="fare-pill complete">
                <i className="fa-solid fa-check" aria-hidden="true" />
                <span>Complete</span>
              </span>
            )}
          </div>

          <div className="fare-quick-actions">
            <button
              type="button"
              className={`fare-action-link ${showZoneFill ? 'active' : ''}`}
              onClick={() => setShowZoneFill((v) => !v)}
            >
              <i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" />
              <span>Fill by Zone</span>
            </button>
            <span className="fare-action-divider" aria-hidden="true" />
            <button
              type="button"
              className="fare-action-link pdf"
              onClick={handleDownloadPdf}
              disabled={exportingPdf}
              title="Download Booking Matrix, Parcel Matrix, and full Route Directory as PDF"
            >
              <i
                className={`fa-solid ${exportingPdf ? 'fa-spinner fa-spin' : 'fa-file-pdf'}`}
                aria-hidden="true"
              />
              <span>{exportingPdf ? 'Exporting...' : 'PDF'}</span>
            </button>
          </div>
        </div>

        {/* Row 2: View Switcher + Symmetrical Toggle */}
        <div className="fare-toolbar">
          <div className="fare-seg-group" role="tablist" aria-label="Pricing view">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'matrix'}
              className={`fare-seg-btn ${viewMode === 'matrix' ? 'active' : ''}`}
              onClick={() => setViewMode('matrix')}
            >
              <i className="fa-solid fa-table-cells" aria-hidden="true" />
              <span>Matrix</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'origin'}
              className={`fare-seg-btn ${viewMode === 'origin' ? 'active' : ''}`}
              onClick={() => setViewMode('origin')}
            >
              <i className="fa-solid fa-list-check" aria-hidden="true" />
              <span>By Origin</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={`fare-seg-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <i className="fa-solid fa-bars" aria-hidden="true" />
              <span>List</span>
            </button>
          </div>

          <button
            type="button"
            className={`fare-sym-toggle ${symmetrical ? 'on' : 'off'}`}
            onClick={() => setSymmetrical((s) => !s)}
            aria-pressed={symmetrical}
            title={
              symmetrical
                ? 'Symmetrical ON: changing A → B mirrors B → A automatically'
                : 'One-Way ON: set A → B and B → A separately'
            }
          >
            <span className="fare-sym-track" aria-hidden="true">
              <span className="fare-sym-thumb" />
            </span>
            <span>{symmetrical ? 'A ↔ B Same' : 'One-Way'}</span>
          </button>
        </div>

        {/* Collapsible Fill-by-Zone Drawer */}
        {showZoneFill && (
          <div className="fare-zone-drawer">
            <div className="fare-zone-drawer-head">
              <div>
                <h3 className="fare-zone-drawer-title">
                  <i className="fa-solid fa-wand-magic-sparkles pricing-section-icon" aria-hidden="true" />
                  <span>Quick Fill by Zone</span>
                </h3>
                <p className="fare-zone-drawer-sub">
                  Set default prices per zone pair, then tweak individual exceptions in the grid.
                </p>
              </div>
              <button
                type="button"
                className="pricing-ghost-btn pricing-icon-btn"
                onClick={() => setShowZoneFill(false)}
              >
                <i className="fa-solid fa-xmark" aria-hidden="true" />
                <span>Close</span>
              </button>
            </div>

            <div className="fare-zone-pairs">
              {zonePairs.map((zp) => {
                const val = zoneDefaults[zp.key] || { ride: '', parcel: '' };
                return (
                  <div key={zp.key} className="fare-zone-pair-row">
                    <span className="fare-zone-pair-label">
                      <i
                        className={`fa-solid ${
                          zp.zoneA === zp.zoneB ? 'fa-circle-nodes' : 'fa-arrows-left-right'
                        }`}
                        aria-hidden="true"
                      />
                      <span>{zp.label}</span>
                    </span>
                    <div className="fare-zone-pair-inputs">
                      <label className="fare-inline-field">
                        <i className="fa-solid fa-motorcycle" aria-hidden="true" />
                        <span>Booking</span>
                        <div className="fare-mini-currency">
                          <span>GH₵</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={val.ride}
                            onChange={(e) =>
                              setZoneDefaults((prev) => ({
                                ...prev,
                                [zp.key]: { ...val, ride: sanitizeDecimal(e.target.value) }
                              }))
                            }
                          />
                        </div>
                      </label>
                      <label className="fare-inline-field">
                        <i className="fa-solid fa-box" aria-hidden="true" />
                        <span>Parcel</span>
                        <div className="fare-mini-currency">
                          <span>GH₵</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="= Booking"
                            value={val.parcel}
                            onChange={(e) =>
                              setZoneDefaults((prev) => ({
                                ...prev,
                                [zp.key]: { ...val, parcel: sanitizeDecimal(e.target.value) }
                              }))
                            }
                          />
                        </div>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="fare-zone-drawer-foot">
              <label className="pricing-checkbox-pill">
                <input
                  type="checkbox"
                  checked={onlyFillMissing}
                  onChange={(e) => setOnlyFillMissing(e.target.checked)}
                />
                <span>Only fill missing routes (keep existing prices)</span>
              </label>
              <button
                type="button"
                className="pricing-primary-btn"
                onClick={handleApplyZoneDefaults}
              >
                <i className="fa-solid fa-check" aria-hidden="true" />
                <span>Apply to Draft</span>
              </button>
            </div>
          </div>
        )}

        {/* VIEW 1: MATRIX GRID */}
        {viewMode === 'matrix' && (
          <div className="fare-matrix-section">
            <div className="fare-matrix-controls">
              {/* Calm Underline Channel Switcher */}
              <div className="fare-channel-switch" role="tablist" aria-label="Price channel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={channelMode === 'ride'}
                  className={`fare-channel-btn ${channelMode === 'ride' ? 'active ride' : ''}`}
                  onClick={() => setChannelMode('ride')}
                >
                  <i className="fa-solid fa-motorcycle" aria-hidden="true" />
                  <span>Booking</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={channelMode === 'parcel'}
                  className={`fare-channel-btn ${channelMode === 'parcel' ? 'active parcel' : ''}`}
                  onClick={() => setChannelMode('parcel')}
                >
                  <i className="fa-solid fa-box" aria-hidden="true" />
                  <span>Parcel</span>
                  {coverage.parcelOverrides > 0 && (
                    <span className="fare-channel-count">{coverage.parcelOverrides}</span>
                  )}
                </button>
              </div>

              {/* Zone Filter Pills */}
              {zoneNames.length > 1 && (
                <div className="fare-zone-chips" aria-label="Filter origin rows by zone">
                  <button
                    type="button"
                    className={`fare-zone-chip ${zoneFilter === 'ALL' ? 'active' : ''}`}
                    onClick={() => setZoneFilter('ALL')}
                  >
                    All
                  </button>
                  {zoneNames.map((z) => (
                    <button
                      key={z}
                      type="button"
                      className={`fare-zone-chip ${zoneFilter === z ? 'active' : ''}`}
                      onClick={() => setZoneFilter(z)}
                    >
                      {z}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="fare-matrix-legend">
              <span className="legend-item">
                <i className="legend-swatch priced" /> Priced
              </span>
              <span className="legend-item">
                <i className="legend-swatch missing" /> Missing
              </span>
              <span className="legend-item">
                <i className="legend-swatch dirty" /> Edited
              </span>
              {channelMode === 'ride' ? (
                <span className="legend-item">
                  <i className="legend-dot parcel-dot" /> Custom parcel
                </span>
              ) : (
                <span className="legend-item">Blank matches booking</span>
              )}
              <span className="legend-hint">Enter / ↑ / ↓ moves rows</span>
            </div>

            <div className="fare-matrix-scroll">
              <table className="fare-matrix-table">
                <thead>
                  {/* Top Zone Band Row */}
                  <tr className="fare-zone-band-row">
                    <th className="fare-sticky-corner" rowSpan={2}>
                      <span className="fare-corner-to">To →</span>
                      <span className="fare-corner-from">From ↓</span>
                    </th>
                    {zoneGroups.map((group, gi) => (
                      <th
                        key={group.zone}
                        colSpan={group.items.length}
                        className={`fare-zone-band ${gi > 0 ? 'zone-divider-left' : ''}`}
                      >
                        {group.zone}
                      </th>
                    ))}
                  </tr>

                  {/* Destination Area Column Headers */}
                  <tr className="fare-col-header-row">
                    {activeAreas.map((to, colIdx) => {
                      const prevZone = colIdx > 0 ? activeAreas[colIdx - 1].zone : to.zone;
                      const isZoneStart = colIdx > 0 && to.zone !== prevZone;
                      const isHighlighted = activeCell?.colId === to.id;
                      return (
                        <th
                          key={to.id}
                          title={to.name}
                          className={`fare-col-head ${isZoneStart ? 'zone-divider-left' : ''} ${
                            isHighlighted ? 'crosshair' : ''
                          }`}
                        >
                          <span>{shortAreaLabel(to.name)}</span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>

                <tbody>
                  {matrixRows.map((from, rowIdx) => {
                    const prevRowZone = rowIdx > 0 ? matrixRows[rowIdx - 1].zone : from.zone;
                    const isRowZoneStart = rowIdx > 0 && from.zone !== prevRowZone;
                    const rowHighlighted = activeCell?.rowId === from.id;

                    return (
                      <tr key={from.id} className={isRowZoneStart ? 'zone-divider-top' : ''}>
                        <th
                          className={`fare-row-head ${rowHighlighted ? 'crosshair' : ''}`}
                          title={`${from.name} (${from.zone})`}
                        >
                          <span className="fare-row-name">{from.name}</span>
                          <span className="fare-row-zone">{from.zone}</span>
                        </th>

                        {activeAreas.map((to, colIdx) => {
                          const prevColZone = colIdx > 0 ? activeAreas[colIdx - 1].zone : to.zone;
                          const isColZoneStart = colIdx > 0 && to.zone !== prevColZone;
                          const isSame = from.id === to.id;
                          const vals = getCellValues(from.id, to.id);
                          const displayVal = channelMode === 'ride' ? vals.ride : vals.parcel;
                          const hasRide = vals.ride.trim() !== '';
                          const hasCustomParcel = vals.parcel.trim() !== '';
                          const dirty = isChannelDirty(from.id, to.id, channelMode);
                          const missingParcelRide =
                            channelMode === 'parcel' && !hasRide && hasCustomParcel;

                          const cellStateClass = dirty
                            ? 'dirty'
                            : missingParcelRide
                            ? 'warn'
                            : isSame && !displayVal
                            ? 'same'
                            : channelMode === 'ride'
                            ? hasRide
                              ? 'priced'
                              : 'missing'
                            : hasCustomParcel
                            ? 'parcel-custom'
                            : hasRide
                            ? 'parcel-inherit'
                            : 'missing';

                          const placeholder =
                            channelMode === 'ride'
                              ? isSame
                                ? '—'
                                : '—'
                              : hasRide
                              ? `=${vals.ride}`
                              : '—';

                          return (
                            <td
                              key={to.id}
                              className={`fare-cell ${cellStateClass} ${
                                isColZoneStart ? 'zone-divider-left' : ''
                              } ${
                                activeCell &&
                                (activeCell.rowId === from.id || activeCell.colId === to.id)
                                  ? 'crosshair'
                                  : ''
                              }`}
                            >
                              <div className="fare-cell-wrap">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  className="fare-cell-input"
                                  value={displayVal}
                                  placeholder={placeholder}
                                  data-matrix-row={rowIdx}
                                  data-matrix-col={colIdx}
                                  aria-label={`${
                                    channelMode === 'ride' ? 'Booking' : 'Parcel'
                                  } fare from ${from.name} to ${to.name}`}
                                  title={
                                    channelMode === 'parcel' && hasRide && !hasCustomParcel
                                      ? `${from.name} → ${to.name}: inherits booking price GH₵ ${vals.ride}`
                                      : `${from.name} → ${to.name}`
                                  }
                                  onFocus={() => setActiveCell({ rowId: from.id, colId: to.id })}
                                  onBlur={() => setActiveCell(null)}
                                  onChange={(e) =>
                                    handleCellChange(from.id, to.id, channelMode, e.target.value)
                                  }
                                  onKeyDown={(e) => handleMatrixKeyDown(e, rowIdx, colIdx)}
                                />
                                {channelMode === 'ride' && hasCustomParcel && (
                                  <span
                                    className="fare-parcel-badge"
                                    title={`Custom parcel price: GH₵ ${vals.parcel}`}
                                  />
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* VIEW 2: BY ORIGIN (MOBILE-FRIENDLY QUICK FILL) */}
        {viewMode === 'origin' && (
          <div className="fare-origin-section">
            <div className="fare-origin-header">
              <div className="pricing-field fare-origin-select-wrap">
                <label className="pricing-label" htmlFor="fare-origin-select">
                  <i className="fa-solid fa-location-dot pricing-label-icon" aria-hidden="true" />
                  <span>Pickup Area (Origin)</span>
                </label>
                <select
                  id="fare-origin-select"
                  className="pricing-select"
                  value={selectedOriginId}
                  onChange={(e) => setSelectedOriginId(e.target.value)}
                >
                  {zoneGroups.map((g) => (
                    <optgroup key={g.zone} label={g.zone}>
                      {g.items.map((a) => {
                        const missingCount = missingByOriginId[a.id] || 0;
                        return (
                          <option key={a.id} value={a.id}>
                            {a.name}
                            {missingCount > 0 ? ` (${missingCount} missing)` : ' (complete)'}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
              </div>

              <button
                type="button"
                className={`fare-missing-filter-btn ${onlyMissingOrigin ? 'active' : ''}`}
                onClick={() => setOnlyMissingOrigin((v) => !v)}
              >
                <i className="fa-solid fa-filter" aria-hidden="true" />
                <span>{onlyMissingOrigin ? 'Showing Missing Only' : 'Show Missing Only'}</span>
                {selectedOrigin && (
                  <span className="fare-mini-badge">
                    {missingByOriginId[selectedOrigin.id] || 0}
                  </span>
                )}
              </button>
            </div>

            {selectedOrigin && (
              <div className="fare-origin-list">
                {originDestinations.length === 0 ? (
                  <div className="pricing-empty">
                    <i className="fa-solid fa-circle-check pricing-empty-icon success" aria-hidden="true" />
                    <p className="pricing-empty-title">All routes from {selectedOrigin.name} are priced</p>
                    <p className="pricing-empty-sub">
                      Uncheck "Showing Missing Only" to review or edit existing fares.
                    </p>
                  </div>
                ) : (
                  originDestinations.map((to) => {
                    const vals = getCellValues(selectedOrigin.id, to.id);
                    const dirty = isCellDirty(selectedOrigin.id, to.id);
                    const savedExists = Boolean(savedFaresMap[pairKey(selectedOrigin.id, to.id)]);
                    const hasRide = vals.ride.trim() !== '';

                    return (
                      <div
                        key={to.id}
                        className={`fare-origin-card ${
                          dirty ? 'dirty' : hasRide ? 'priced' : 'missing'
                        }`}
                      >
                        <div className="fare-origin-card-top">
                          <div className="fare-origin-dest">
                            <span className="fare-origin-arrow" aria-hidden="true">
                              <i
                                className={`fa-solid ${
                                  symmetrical ? 'fa-arrows-left-right' : 'fa-arrow-right'
                                }`}
                              />
                            </span>
                            <div>
                              <div className="fare-origin-dest-name">{to.name}</div>
                              <div className="fare-origin-dest-zone">{to.zone}</div>
                            </div>
                          </div>

                          <div className="fare-origin-status-group">
                            {dirty ? (
                              <span className="fare-status-pill dirty">
                                <i className="fa-solid fa-pen" aria-hidden="true" />
                                <span>Edited</span>
                              </span>
                            ) : hasRide ? (
                              <span className="fare-status-pill priced">
                                <i className="fa-solid fa-check" aria-hidden="true" />
                                <span>Priced</span>
                              </span>
                            ) : (
                              <span className="fare-status-pill missing">
                                <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />
                                <span>Missing</span>
                              </span>
                            )}
                            {savedExists && (
                              <button
                                type="button"
                                className="fare-remove-icon-btn"
                                title={`Remove fare for ${selectedOrigin.name} → ${to.name}`}
                                aria-label={`Remove fare for ${selectedOrigin.name} to ${to.name}`}
                                onClick={() => handleDeleteRoute(selectedOrigin.id, to.id)}
                              >
                                <i className="fa-solid fa-trash-can" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="fare-origin-inputs">
                          <label className="fare-origin-input-group">
                            <span className="fare-origin-input-label">
                              <i className="fa-solid fa-motorcycle" aria-hidden="true" />
                              <span>Booking Price</span>
                            </span>
                            <div className="pricing-currency-wrap">
                              <span className="pricing-currency-prefix">GH₵</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="e.g. 10.00"
                                value={vals.ride}
                                onChange={(e) =>
                                  handleCellChange(
                                    selectedOrigin.id,
                                    to.id,
                                    'ride',
                                    e.target.value
                                  )
                                }
                                className="pricing-input fare-origin-input"
                              />
                            </div>
                          </label>

                          <label className="fare-origin-input-group">
                            <span className="fare-origin-input-label">
                              <i className="fa-solid fa-box" aria-hidden="true" />
                              <span>Parcel Price</span>
                            </span>
                            <div className="pricing-currency-wrap">
                              <span className="pricing-currency-prefix">GH₵</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder={hasRide ? `= ${vals.ride}` : 'Same as booking'}
                                value={vals.parcel}
                                onChange={(e) =>
                                  handleCellChange(
                                    selectedOrigin.id,
                                    to.id,
                                    'parcel',
                                    e.target.value
                                  )
                                }
                                className="pricing-input fare-origin-input"
                              />
                            </div>
                          </label>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {/* VIEW 3: FLAT SEARCHABLE LIST */}
        {viewMode === 'list' && (
          <div className="fare-list-section">
            <div className="fare-list-head">
              <p className="pricing-surface-hint" style={{ margin: 0 }}>
                {fares.length} saved {fares.length === 1 ? 'route direction' : 'route directions'}
              </p>
              <div className="pricing-search-box">
                <i className="fa-solid fa-magnifying-glass" />
                <input
                  type="search"
                  placeholder="Filter by area..."
                  value={listSearch}
                  onChange={(e) => setListSearch(e.target.value)}
                  className="pricing-input"
                />
              </div>
            </div>

            {filteredFares.length === 0 ? (
              <div className="pricing-empty">
                <i className="fa-solid fa-magnifying-glass pricing-empty-icon" aria-hidden="true" />
                <p className="pricing-empty-title">No matching routes</p>
                <p className="pricing-empty-sub">
                  Switch to <strong>Matrix</strong> or <strong>By Origin</strong> to set route fares.
                </p>
              </div>
            ) : (
              <div className="pricing-routes-list">
                {filteredFares.map((fare) => (
                  <div key={fare.id} className="pricing-route-row">
                    <div className="pricing-route-endpoints">
                      <span>{areaById[fare.fromAreaId]?.name || 'Area'}</span>
                      <span className="pricing-route-arrow" aria-hidden="true">
                        <i className="fa-solid fa-arrow-right" />
                      </span>
                      <span>{areaById[fare.toAreaId]?.name || 'Area'}</span>
                    </div>

                    <div className="pricing-route-meta">
                      <span className="pricing-fare-chip" title="Booking (Ride) price">
                        <i className="fa-solid fa-motorcycle" aria-hidden="true" />
                        <span>GH₵ {fare.rideFare.toFixed(2)}</span>
                      </span>
                      <span
                        className={`pricing-fare-chip parcel ${
                          fare.parcelFare == null ? 'inherit' : ''
                        }`}
                        title={
                          fare.parcelFare != null
                            ? 'Custom parcel price'
                            : 'Parcel matches booking price'
                        }
                      >
                        <i className="fa-solid fa-box" aria-hidden="true" />
                        <span>
                          {fare.parcelFare != null
                            ? `GH₵ ${fare.parcelFare.toFixed(2)}`
                            : 'Same'}
                        </span>
                      </span>
                      <div className="pricing-row-actions">
                        <button
                          type="button"
                          className="pricing-ghost-btn pricing-icon-btn"
                          onClick={() => {
                            setSelectedOriginId(fare.fromAreaId);
                            setOnlyMissingOrigin(false);
                            setViewMode('origin');
                          }}
                        >
                          <i className="fa-solid fa-pen-to-square" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          className="pricing-ghost-btn danger pricing-icon-btn"
                          onClick={() => handleDeleteRoute(fare.fromAreaId, fare.toAreaId)}
                        >
                          <i className="fa-solid fa-trash-can" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Sticky Save Changes Bar (only visible when there are unsaved edits) */}
      {dirtyEntries.length > 0 && (
        <div className="fare-save-bar" role="status" aria-live="polite">
          <div className="fare-save-bar-info">
            <span className="fare-save-count">{dirtyEntries.length}</span>
            <span>
              unsaved {dirtyEntries.length === 1 ? 'route change' : 'route changes'}
              {symmetrical ? ' (A ↔ B synced)' : ''}
            </span>
          </div>
          <div className="fare-save-bar-actions">
            <button
              type="button"
              className="pricing-ghost-btn pricing-icon-btn"
              onClick={() => setDrafts({})}
              disabled={saving}
            >
              <i className="fa-solid fa-rotate-left" aria-hidden="true" />
              <span>Discard</span>
            </button>
            <button
              type="button"
              className="pricing-primary-btn"
              onClick={handleSaveChanges}
              disabled={saving}
            >
              <i
                className={`fa-solid ${saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'}`}
                aria-hidden="true"
              />
              <span>{saving ? 'Saving...' : `Save Changes (${dirtyEntries.length})`}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
