import type { PricingArea, AreaFare } from '../types';

export interface ExportPricingPdfParams {
  areas: PricingArea[];
  fares: AreaFare[];
  symmetrical: boolean;
  commissionPercent?: number;
  minCommission?: number;
  hasUnsavedChanges?: boolean;
}

function pairKey(fromId: string, toId: string): string {
  return `${fromId}:${toId}`;
}

function formatAmount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '-';
  return value.toFixed(2);
}

function shortColLabel(name: string): string {
  return name
    .replace(/\bJunction\b/gi, 'Jct')
    .replace(/\bStation\b/gi, 'Stn')
    .replace(/\bMain Lorry\b/gi, 'Lorry');
}

function buildDateStamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Generates and downloads a formatted landscape A4 PDF containing:
 *  1. Booking (Ride) Fare Matrix (GHS)
 *  2. Parcel Delivery Fare Matrix (GHS)
 *  3. Complete Route Directory table
 *
 * Uses dynamic imports so jsPDF is only loaded when the admin exports a PDF.
 */
export async function exportPricingPdf(
  params: ExportPricingPdfParams
): Promise<{ filename: string; routeCount: number }> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable')
  ]);

  const {
    areas,
    fares,
    symmetrical,
    commissionPercent,
    minCommission,
    hasUnsavedChanges = false
  } = params;

  // Group active areas by zone (matching the admin matrix order)
  const groupsMap = new Map<string, PricingArea[]>();
  for (const area of areas) {
    if (!area.isActive) continue;
    const z = (area.zone || 'General').trim() || 'General';
    const list = groupsMap.get(z) || [];
    list.push(area);
    groupsMap.set(z, list);
  }
  const zoneGroups = Array.from(groupsMap.entries()).map(([zone, items]) => ({
    zone,
    items
  }));
  const activeAreas = zoneGroups.flatMap((g) => g.items);

  // Lookup map of active fares
  const fareMap = new Map<string, AreaFare>();
  for (const f of fares) {
    if (f.isActive) {
      fareMap.set(pairKey(f.fromAreaId, f.toAreaId), f);
    }
  }

  // Coverage stats (excluding same-area pairs)
  let pricedCount = 0;
  let totalCount = 0;
  let customParcelCount = 0;

  if (symmetrical) {
    for (let i = 0; i < activeAreas.length; i++) {
      for (let j = i + 1; j < activeAreas.length; j++) {
        totalCount++;
        const fwd = fareMap.get(pairKey(activeAreas[i].id, activeAreas[j].id));
        const rev = fareMap.get(pairKey(activeAreas[j].id, activeAreas[i].id));
        if (fwd || rev) pricedCount++;
        if (fwd?.parcelFare != null || rev?.parcelFare != null) customParcelCount++;
      }
    }
  } else {
    for (const from of activeAreas) {
      for (const to of activeAreas) {
        if (from.id === to.id) continue;
        totalCount++;
        const match = fareMap.get(pairKey(from.id, to.id));
        if (match) pricedCount++;
        if (match?.parcelFare != null) customParcelCount++;
      }
    }
  }

  const now = new Date();
  const dateStamp = buildDateStamp(now);
  const generatedLabel = now.toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4'
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;

  const drawPageHeader = (title: string, subtitle: string, accentRgb: [number, number, number]) => {
    doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
    doc.rect(0, 0, pageWidth, 18, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('MEYOURM', marginX, 8.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`|   ${title}`, marginX + 24, 8.2);

    doc.setFontSize(8.2);
    doc.text(`Exported: ${generatedLabel}`, pageWidth - marginX, 8.2, { align: 'right' });

    doc.setFontSize(8);
    doc.setTextColor(226, 232, 240);
    doc.text(subtitle, marginX, 13.8);

    if (hasUnsavedChanges) {
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(254, 240, 138);
      doc.text('Includes unsaved draft edits', pageWidth - marginX, 13.8, { align: 'right' });
    }
  };

  // Helper to build matrix headers + body for either 'ride' or 'parcel'
  const buildMatrix = (channel: 'ride' | 'parcel') => {
    const zoneHeaderRow: Array<Record<string, unknown>> = [
      {
        content: 'From \\ To (GHS)',
        rowSpan: 2,
        styles: {
          halign: 'left',
          valign: 'middle',
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontStyle: 'bold'
        }
      }
    ];

    for (const g of zoneGroups) {
      zoneHeaderRow.push({
        content: g.zone.toUpperCase(),
        colSpan: g.items.length,
        styles: {
          halign: 'center',
          fillColor: channel === 'ride' ? [219, 234, 254] : [254, 243, 199],
          textColor: channel === 'ride' ? [6, 58, 155] : [146, 64, 14],
          fontStyle: 'bold',
          fontSize: 7
        }
      });
    }

    const colHeaderRow = activeAreas.map((area) => shortColLabel(area.name));

    const body = activeAreas.map((from) => {
      const row: Array<{ content: string; styles?: Record<string, unknown> }> = [
        {
          content: from.name,
          styles: {
            fontStyle: 'bold',
            fillColor: [248, 250, 252],
            textColor: [15, 23, 42],
            halign: 'left'
          }
        }
      ];

      for (const to of activeAreas) {
        const isSame = from.id === to.id;
        const match = fareMap.get(pairKey(from.id, to.id));

        if (!match) {
          row.push({
            content: isSame ? '-' : '-',
            styles: isSame
              ? { fillColor: [241, 245, 249], textColor: [148, 163, 184], halign: 'center' }
              : { fillColor: [255, 251, 235], textColor: [180, 83, 9], halign: 'center' }
          });
          continue;
        }

        if (channel === 'ride') {
          row.push({
            content: formatAmount(match.rideFare),
            styles: {
              fillColor: [255, 255, 255],
              textColor: [15, 23, 42],
              fontStyle: 'bold',
              halign: 'center'
            }
          });
        } else {
          const hasCustomParcel = match.parcelFare != null;
          row.push({
            content: hasCustomParcel
              ? `${formatAmount(match.parcelFare)} *`
              : formatAmount(match.rideFare),
            styles: hasCustomParcel
              ? {
                  fillColor: [254, 249, 195],
                  textColor: [133, 77, 14],
                  fontStyle: 'bold',
                  halign: 'center'
                }
              : {
                  fillColor: [248, 250, 252],
                  textColor: [100, 116, 139],
                  fontStyle: 'normal',
                  halign: 'center'
                }
          });
        }
      }

      return row;
    });

    return { head: [zoneHeaderRow, colHeaderRow], body };
  };

  // Scale matrix font size gently if admin adds lots of areas
  const matrixFontSize = activeAreas.length > 12 ? 6 : activeAreas.length > 9 ? 6.8 : 7.8;

  // -------- PAGE 1: BOOKING (RIDE) FARE MATRIX --------
  const commissionText =
    commissionPercent != null
      ? `   |   Commission: ${commissionPercent}% (min GHS ${(minCommission ?? 0).toFixed(2)})`
      : '';

  drawPageHeader(
    'Route & Pricing Sheet',
    `Mode: ${symmetrical ? 'Symmetrical (A <-> B same)' : 'One-Way (A -> B)'}   |   Currency: GHS${commissionText}`,
    [6, 58, 155]
  );

  // Summary strip
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, 22, pageWidth - marginX * 2, 11, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  const missingCount = Math.max(0, totalCount - pricedCount);
  doc.text(`Active Areas: ${activeAreas.length}`, marginX + 4, 28.8);
  doc.text(`Routes Priced: ${pricedCount} / ${totalCount}`, marginX + 46, 28.8);
  doc.setTextColor(missingCount > 0 ? 180 : 22, missingCount > 0 ? 83 : 101, missingCount > 0 ? 9 : 52);
  doc.text(missingCount > 0 ? `Missing: ${missingCount}` : 'All Routes Priced', marginX + 98, 28.8);
  doc.setTextColor(15, 23, 42);
  doc.text(`Custom Parcel Rates: ${customParcelCount}`, marginX + 142, 28.8);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(6, 58, 155);
  doc.text('1. Booking (Ride) Fare Matrix (GHS)', marginX, 40);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(100, 116, 139);
  doc.text('Yellow dashed / "-" cells indicate routes without a saved fare yet.', marginX, 44.5);

  if (activeAreas.length > 0) {
    const rideMatrix = buildMatrix('ride');
    autoTable(doc, {
      startY: 47,
      margin: { left: marginX, right: marginX, bottom: 14 },
      head: rideMatrix.head as never,
      body: rideMatrix.body as never,
      theme: 'grid',
      styles: {
        fontSize: matrixFontSize,
        cellPadding: { top: 2.6, right: 1.8, bottom: 2.6, left: 1.8 },
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        overflow: 'linebreak'
      },
      headStyles: {
        fillColor: [248, 250, 252],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        halign: 'center',
        valign: 'middle',
        fontSize: matrixFontSize - 0.3
      },
      columnStyles: {
        0: { cellWidth: 42 }
      }
    });
  }

  // -------- PAGE 2: PARCEL FARE MATRIX --------
  doc.addPage('a4', 'landscape');
  drawPageHeader(
    'Parcel Delivery Fare Matrix',
    'Cells marked with (*) have a custom parcel price. Other priced routes match the Booking price.',
    [180, 83, 9]
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(180, 83, 9);
  doc.text('2. Parcel Delivery Fare Matrix (GHS)', marginX, 26);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(100, 116, 139);
  doc.text('Highlighted cells (*) = custom parcel override. Grey cells = inherits Booking price.', marginX, 30.5);

  if (activeAreas.length > 0) {
    const parcelMatrix = buildMatrix('parcel');
    autoTable(doc, {
      startY: 33.5,
      margin: { left: marginX, right: marginX, bottom: 14 },
      head: parcelMatrix.head as never,
      body: parcelMatrix.body as never,
      theme: 'grid',
      styles: {
        fontSize: matrixFontSize,
        cellPadding: { top: 2.6, right: 1.8, bottom: 2.6, left: 1.8 },
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        overflow: 'linebreak'
      },
      headStyles: {
        fillColor: [248, 250, 252],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        halign: 'center',
        valign: 'middle',
        fontSize: matrixFontSize - 0.3
      },
      columnStyles: {
        0: { cellWidth: 42 }
      }
    });
  }

  // -------- PAGE 3+: COMPLETE ROUTE DIRECTORY --------
  doc.addPage('a4', 'landscape');
  drawPageHeader(
    'Complete Route Directory',
    'Structured route-by-route listing of all active Booking and Parcel fares (GHS).',
    [6, 58, 155]
  );

  const directoryRows: string[][] = [];
  for (let i = 0; i < activeAreas.length; i++) {
    const from = activeAreas[i];
    for (let j = symmetrical ? i + 1 : 0; j < activeAreas.length; j++) {
      if (i === j) continue;
      const to = activeAreas[j];

      const match = fareMap.get(pairKey(from.id, to.id));
      const reverseMatch = symmetrical ? fareMap.get(pairKey(to.id, from.id)) : undefined;
      const effective = match || reverseMatch;

      if (!effective) {
        directoryRows.push([
          from.name,
          from.zone || 'General',
          symmetrical ? '<->' : '->',
          to.name,
          to.zone || 'General',
          'Not set',
          'Not set',
          'Missing fare'
        ]);
      } else {
        const hasCustomParcel = effective.parcelFare != null;
        directoryRows.push([
          from.name,
          from.zone || 'General',
          symmetrical ? '<->' : '->',
          to.name,
          to.zone || 'General',
          formatAmount(effective.rideFare),
          formatAmount(hasCustomParcel ? effective.parcelFare : effective.rideFare),
          hasCustomParcel ? 'Custom parcel' : 'Parcel = Booking'
        ]);
      }
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(6, 58, 155);
  doc.text('3. Full Route Directory', marginX, 26);

  autoTable(doc, {
    startY: 30,
    margin: { left: marginX, right: marginX, bottom: 14 },
    head: [['From Area', 'From Zone', 'Dir', 'To Area', 'To Zone', 'Booking (GHS)', 'Parcel (GHS)', 'Note']],
    body: directoryRows.length
      ? directoryRows
      : [['No active route pairs available', '', '', '', '', '', '', '']],
    theme: 'striped',
    styles: {
      fontSize: 7.8,
      cellPadding: { top: 2.2, right: 2.5, bottom: 2.2, left: 2.5 },
      lineColor: [226, 232, 240],
      lineWidth: 0.15
    },
    headStyles: {
      fillColor: [6, 58, 155],
      textColor: [255, 255, 255],
      fontStyle: 'bold'
    },
    columnStyles: {
      2: { halign: 'center', cellWidth: 12 },
      5: { halign: 'right', cellWidth: 26 },
      6: { halign: 'right', cellWidth: 26 },
      7: { cellWidth: 32 }
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.raw) {
        const raw = hookData.row.raw as string[];
        if (raw[7] === 'Missing fare' && (hookData.column.index === 5 || hookData.column.index === 6 || hookData.column.index === 7)) {
          hookData.cell.styles.textColor = [180, 83, 9];
          hookData.cell.styles.fontStyle = 'italic';
        }
      }
    }
  });

  // Stamp footer on every page
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 10, pageWidth - marginX, pageHeight - 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Meyourm Okada Booking  |  Official Pricing Sheet (All amounts in GHS)',
      marginX,
      pageHeight - 5.8
    );
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - marginX, pageHeight - 5.8, {
      align: 'right'
    });
  }

  const filename = `meyourm-pricing-${dateStamp}.pdf`;
  doc.save(filename);

  return { filename, routeCount: pricedCount };
}
