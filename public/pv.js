// Payment voucher: builds the Excel file (the health centre's own 01_PV template, filled in)
// and a PDF drawn from the same layout. Dhivehi labels use Faruma, English uses Calibri.
import { PV, PV_STYLES, PV_THEME } from './pv-template.js';
import { zip, xmlEsc } from './xlsx.js';

export const PV_FIXED = { activity: 'S027004018001001', costCentre: 'C16229999', fund: 'C-GOM', functArea: '1622', bizArea: '1622' };
export const PV_TYPES = ['Budget', 'Petty Cash', 'Staff Fund'];

// ---------------------------------------------------------------------------
// Numbers to words: 1620.5 -> "One Thousand Six Hundred and Twenty Rufiyaa and Fifty Laari Only"
// ---------------------------------------------------------------------------
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
  'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function under1000(n) {
  const h = Math.floor(n / 100), r = n % 100, out = [];
  if (h) out.push(ONES[h] + ' Hundred');
  if (r) {
    if (h) out.push('and');
    out.push(r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? '-' + ONES[r % 10] : ''));
  }
  return out.join(' ');
}
export function intWords(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'Zero';
  const parts = [];
  for (const [v, w] of [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']]) {
    if (n >= v) { parts.push(under1000(Math.floor(n / v)) + ' ' + w); n %= v; }
  }
  if (n) parts.push((parts.length && n < 100 ? 'and ' : '') + under1000(n));
  return parts.join(' ');
}
export function amountWords(amount) {
  const cents = Math.round(Math.abs(Number(amount) || 0) * 100);
  const rf = Math.floor(cents / 100), l = cents % 100;
  return `${intWords(rf)} Rufiyaa${l ? ` and ${intWords(l)} Laari` : ''} Only`;
}

// ---------------------------------------------------------------------------
// PV numbers: PV/1622/2026/0045 -> PV/1622/2026/0046 (a new year starts again at 0001)
// Budget vouchers have their own series: B-PV/1622/2027/0001 (prefix 'B-')
// ---------------------------------------------------------------------------
export function nextPvNo(latest, year, prefix = '') {
  const y = String(year);
  if (!latest) return `${prefix}PV/1622/${y}/0001`;
  const m = String(latest).match(/^(.*?)(\d{4})(\D+)(\d+)\s*$/);
  if (m) {
    if (+m[2] < +y) return `${m[1]}${y}${m[3]}${'1'.padStart(m[4].length, '0')}`;
    return `${m[1]}${m[2]}${m[3]}${String(+m[4] + 1).padStart(m[4].length, '0')}`;
  }
  const t = String(latest).match(/^(.*?)(\d+)\s*$/);
  return t ? t[1] + String(+t[2] + 1).padStart(t[2].length, '0') : latest;
}

// ---------------------------------------------------------------------------
// Layout: the template rows, with extra invoice / GL rows added when needed
// ---------------------------------------------------------------------------
const INV_ROW = 13, GL_FIRST = 16, GL_LAST = 22, GL_MIN = GL_LAST - GL_FIRST + 1;
const COLS = 'ABCDEFGHIJ';
const isoSerial = (iso) => (iso ? Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000) : null);
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

// v: { type, account, agency, date, pvNo, vendor, note, comments, currency, rate, invoices:[{no,date,total}], lines:[{gl,amount}], signatories:[{label,name,designation}] }
export function pvTotals(v) {
  const rate = Number(v.rate) || 1;
  const lines = v.lines.filter((l) => l.gl || Number(l.amount));
  const doc = round2(lines.reduce((a, l) => a + (Number(l.amount) || 0), 0));
  const mvr = round2(lines.reduce((a, l) => a + round2((Number(l.amount) || 0) * rate), 0));
  const inv = round2(v.invoices.reduce((a, i) => a + (Number(i.total) || 0), 0));
  return { rate, lines, doc, mvr, inv };
}

export function pvLayout(v) {
  const { rate, lines, mvr } = pvTotals(v);
  const invoices = v.invoices.length ? v.invoices : [{}];
  const nInv = invoices.length, nGl = Math.max(GL_MIN, lines.length);
  const dI = nInv - 1, dG = nGl - GL_MIN;
  const glFirst = GL_FIRST + dI, glLast = glFirst + nGl - 1;
  const shift = (r) => (r <= 12 ? r : r <= 15 ? r + dI : r + dI + dG); // rows outside the repeated parts
  const rows = [];
  const tpl = (r) => PV.rows[r] || { ht: null, thick: false, cells: [] };
  const cellsOf = (r) => tpl(r).cells.map(([col, s, val]) => ({ col, s, val }));
  const set = (row, col, val, extra = {}) => { const c = row.cells.find((x) => x.col === col); if (c) Object.assign(c, { val }, extra); };
  for (let r = 1; r <= 40; r++) {
    if (r === INV_ROW) {
      invoices.forEach((inv, i) => {
        const row = { r: INV_ROW + i, ht: tpl(r).ht, thick: tpl(r).thick, cells: cellsOf(r) };
        set(row, 'A', inv.no || null); set(row, 'D', inv.date ? isoSerial(inv.date) : null, { date: true });
        const t = inv.total === '' || inv.total == null ? null : round2(inv.total);
        set(row, 'F', t); set(row, 'H', t == null ? null : round2(t * rate));
        rows.push(row);
      });
      continue;
    }
    if (r >= GL_FIRST && r <= GL_LAST) {
      if (r > GL_FIRST) continue;
      for (let i = 0; i < nGl; i++) {
        const l = lines[i];
        const row = { r: glFirst + i, ht: tpl(r).ht, thick: false, cells: cellsOf(r) };
        if (l) {
          const amt = round2(l.amount);
          set(row, 'A', l.gl ? Number(l.gl) : null); set(row, 'B', PV_FIXED.activity); set(row, 'D', PV_FIXED.costCentre);
          set(row, 'F', PV_FIXED.fund); set(row, 'G', Number(PV_FIXED.functArea)); set(row, 'H', amt); set(row, 'I', round2(amt * rate));
        } else for (const c of row.cells) c.val = null;
        rows.push(row);
      }
      continue;
    }
    const row = { r: shift(r), ht: tpl(r).ht, thick: tpl(r).thick, cells: cellsOf(r) };
    switch (r) {
      case 2: set(row, 'I', v.account || null); break;
      case 3: set(row, 'I', v.type || 'Budget'); break;
      case 5: set(row, 'C', v.agency || null); set(row, 'I', isoSerial(v.date), { date: true }); break;
      case 6: set(row, 'C', Number(PV_FIXED.bizArea)); set(row, 'I', v.pvNo || null); break;
      case 7: set(row, 'C', v.vendor || null); set(row, 'I', v.invoices.length || null); break;
      case 8: set(row, 'B', v.note || null); break;
      case 11: set(row, 'C', v.currency || 'MVR'); set(row, 'I', rate !== 1 ? rate : null); break;
      case 14: set(row, 'B', null, { rich: [['ކޮމެންޓް ', 'Faruma', true], [v.comments ?? v.note ?? '', 'Calibri', true]] }); break;
      case 24: set(row, 'C', amountWords(mvr)); set(row, 'I', mvr, { formula: `SUM(I${glFirst}:J${glLast})` }); break;
      case 25: set(row, 'C', amountWords(mvr)); set(row, 'I', mvr, { formula: `I${shift(24)}` }); break;
      default: break;
    }
    if ([28, 30, 32, 34].includes(r)) {
      const g = (v.signatories || [])[(r - 28) / 2] || {};
      set(row, 'A', (g.label || '').replace(/:?\s*$/, ':'));
      set(row, 'B', `Name: ${g.name || ''}`);
      set(row, 'G', isoSerial(v.sigDate || v.date), { date: true });
    }
    if ([29, 31, 33, 35].includes(r)) {
      const g = (v.signatories || [])[(r - 29) / 2] || {};
      set(row, 'B', `Designation: ${g.designation || ''}`);
    }
    rows.push(row);
  }
  // merged cells, moved with their rows
  const merges = [];
  for (const m of PV.merges) {
    const [a, b] = m.split(':'); const ra = +a.replace(/\D/g, ''), rb = +b.replace(/\D/g, '');
    const ca = a.replace(/\d/g, ''), cb = b.replace(/\d/g, '');
    if (ra === INV_ROW) { for (let i = 0; i < nInv; i++) merges.push(`${ca}${INV_ROW + i}:${cb}${INV_ROW + i}`); continue; }
    if (ra >= GL_FIRST && ra <= GL_LAST) { if (ra === GL_FIRST) for (let i = 0; i < nGl; i++) merges.push(`${ca}${glFirst + i}:${cb}${glFirst + i}`); continue; }
    merges.push(`${ca}${shift(ra)}:${cb}${shift(rb)}`);
  }
  return { rows, merges, lastRow: shift(40) };
}

// ---------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------
const enc = new TextEncoder();
const t = (s) => `<t xml:space="preserve">${xmlEsc(s)}</t>`;
function cellXml(r, c) {
  const ref = c.col + r, s = ` s="${c.s}"`;
  if (c.rich) return `<c r="${ref}"${s} t="inlineStr"><is>${c.rich.map(([txt, font, bold]) => `<r><rPr>${bold ? '<b/>' : ''}<sz val="${font === 'Faruma' ? 10 : 11}"/><rFont val="${font}"/></rPr>${t(txt)}</r>`).join('')}</is></c>`;
  if (c.formula) return `<c r="${ref}"${s}><f>${c.formula}</f><v>${c.val}</v></c>`;
  if (c.val === null || c.val === undefined || c.val === '') return `<c r="${ref}"${s}/>`;
  if (typeof c.val === 'number') return `<c r="${ref}"${s}><v>${c.val}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is>${t(c.val)}</is></c>`;
}
export function pvXlsx(v) {
  const L = pvLayout(v);
  const rowsXml = L.rows.map((row) => `<row r="${row.r}" spans="1:10"${row.ht ? ` ht="${row.ht}" customHeight="1"` : ''}${row.thick ? ' thickBot="1"' : ''}>${row.cells.map((c) => cellXml(row.r, c)).join('')}</row>`).join('');
  const tail = PV.tail.replace(/PV Number: [^&]*/, 'PV Number: ' + xmlEsc(v.pvNo || ''));
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:J${L.lastRow}"/><sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="12.75"/>${PV.cols}<sheetData><row r="1" spans="1:10" ht="9" customHeight="1"/>${rowsXml.replace(/^<row r="1"[^>]*>(<\/row>)?/, '')}</sheetData><mergeCells count="${L.merges.length}">${L.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>${tail}</worksheet>`;
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="Payment Voucher" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'Payment Voucher'!$A$1:$J$${L.lastRow}</definedName></definedNames><calcPr calcId="191028" fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/theme/theme1.xml': PV_THEME,
    'xl/styles.xml': PV_STYLES,
    'xl/worksheets/sheet1.xml': sheet,
  };
  const bytes = zip(Object.entries(files).map(([name, s]) => ({ name, data: enc.encode(s) })));
  return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------------------------------------------------------------------------
// Drawing (used for the PDF and the on-screen preview)
// ---------------------------------------------------------------------------
const THAANA = /[ހ-޿]/;
const FAMILY = {
  Faruma: '"IHC Faruma", "Faruma", "MV Faseyha", "MV Boli", "Noto Sans Thaana", sans-serif',
  Calibri: '"Calibri", "Carlito", "Segoe UI", "Inter", Arial, sans-serif',
  Arial: 'Arial, "Liberation Sans", Helvetica, sans-serif',
};
const fam = (name) => FAMILY[name] || FAMILY.Calibri;
// Faruma (the voucher's Dhivehi labels only, so every device draws the real Faruma)
let farumaReady = null;
export function loadPvFonts() {
  if (!farumaReady) {
    farumaReady = (async () => {
      try {
        if (typeof FontFace === 'undefined' || !document.fonts) return;
        const f = new FontFace('IHC Faruma', 'url(/fonts/faruma-pv.woff2) format("woff2")');
        document.fonts.add(await f.load());
      } catch { /* fall back to an installed Thaana font */ }
    })();
  }
  return farumaReady;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtCell(c, numFmt) {
  const v = c.val;
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'number') return String(v);
  if (c.date || numFmt === 164 || numFmt === 14 || numFmt === 15) {
    const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
    return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`;
  }
  if ([2, 4, 39, 40, 43, 44].includes(numFmt) || (!Number.isInteger(v) && numFmt === 0)) return v.toFixed(2);
  return String(v);
}
const colPx = (w) => Math.floor(w * 7 + 5);
export function pvCanvas(v, scale = 3) {
  const L = pvLayout(v);
  const widths = [...COLS].map((_, i) => colPx(PV.widths[i + 1] || 8.43));
  const xs = [0]; widths.forEach((w) => xs.push(xs[xs.length - 1] + w));
  const heights = {}; let y = 0; const ys = {};
  const lastRow = L.lastRow;
  const byRow = Object.fromEntries(L.rows.map((r) => [r.r, r]));
  for (let r = 1; r <= lastRow; r++) { ys[r] = y; const ht = byRow[r]?.ht ?? 12.75; heights[r] = ht * 96 / 72; y += heights[r]; }
  ys[lastRow + 1] = y;
  const W = xs[10], H = y, pad = 6;
  const cv = document.createElement('canvas');
  cv.width = Math.round((W + pad * 2) * scale); cv.height = Math.round((H + pad * 2) * scale);
  const g = cv.getContext('2d');
  g.scale(scale, scale); g.translate(pad, pad);
  g.fillStyle = '#fff'; g.fillRect(-pad, -pad, W + pad * 2, H + pad * 2);
  const mergeAt = {}; const covered = new Set();
  for (const m of L.merges) {
    const [a, b] = m.split(':');
    const c1 = COLS.indexOf(a.replace(/\d/g, '')), r1 = +a.replace(/\D/g, ''), c2 = COLS.indexOf(b.replace(/\d/g, '')), r2 = +b.replace(/\D/g, '');
    mergeAt[COLS[c1] + r1] = { c1, r1, c2, r2 };
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(COLS[c] + r);
  }
  // text
  for (const row of L.rows) for (const c of row.cells) {
    const key = c.col + row.r;
    if (covered.has(key)) continue;
    const xf = PV.xf[c.s] || {}; const font = PV.fonts[xf.f] || PV.fonts[0];
    const parts = c.rich ? c.rich.map(([txt, f]) => [txt, f]) : [[fmtCell(c, xf.n), font.name]];
    if (!parts.some(([s]) => s)) continue;
    const m = mergeAt[key] || { c1: COLS.indexOf(c.col), r1: row.r, c2: COLS.indexOf(c.col), r2: row.r };
    const x1 = xs[m.c1], x2 = xs[m.c2 + 1], y1 = ys[m.r1], y2 = ys[m.r2 + 1];
    const numeric = typeof c.val === 'number' && !c.rich;
    const align = xf.h || (numeric ? 'right' : 'left');
    g.save();
    g.fillStyle = '#000'; g.textBaseline = 'alphabetic';
    let shrink = 1;
    const px = (f) => (f === font.name ? font.sz : f === 'Faruma' ? 10 : 11) * 96 / 72 * shrink;
    const fontOf = (f) => `${font.b || c.rich ? 'bold ' : ''}${px(f)}px ${fam(f)}`;
    const meas = (s, f) => {
      g.font = fontOf(f); const m = g.measureText(s); const p = px(f);
      // Thaana marks sit well above and below the letters, so use the real ink size; Latin keeps a steady baseline
      const th = THAANA.test(s);
      return { w: m.width, a: Math.max(m.actualBoundingBoxAscent || 0, p * (th ? 0.6 : 0.74)), d: Math.max(m.actualBoundingBoxDescent || 0, p * (th ? 0.25 : 0.2)) };
    };
    const gap = (ln, i) => (i < ln.length - 1 && (THAANA.test(ln[i][0]) || THAANA.test(ln[i + 1][0])) ? 4 : 0);
    const lineW = (ln) => ln.reduce((a, [s, f], i) => a + meas(s, f).w + gap(ln, i), 0);
    const availW = x2 - x1 - (parts.some(([q]) => THAANA.test(q)) ? 10 : 6), availH = y2 - y1 - 3;
    let lines, lineM, blockH;
    // Fit the text inside its box: wrap where Excel would, and make the letters smaller rather than let them cross a border
    for (;;) {
      lines = [parts];
      if (xf.w && parts.length === 1 && lineW(parts) > availW) {
        const words = parts[0][0].split(/\s+/).filter(Boolean); lines = []; let cur = '';
        for (const w of words) { const tryS = cur ? cur + ' ' + w : w; if (meas(tryS, parts[0][1]).w > availW && cur) { lines.push([[cur, parts[0][1]]]); cur = w; } else cur = tryS; }
        if (cur) lines.push([[cur, parts[0][1]]]);
      }
      lineM = lines.map((ln) => { const ms = ln.filter(([s]) => s).map(([s, f]) => meas(s, f)); return { a: Math.max(...ms.map((m) => m.a)), d: Math.max(...ms.map((m) => m.d)), w: lineW(ln) }; });
      blockH = lineM.reduce((a, m) => a + m.a + m.d, 0) + (lines.length - 1) * 1.5;
      if ((Math.max(...lineM.map((m) => m.w)) <= availW && blockH <= availH) || shrink <= 0.5) break;
      shrink -= 0.03;
    }
    let top = xf.v === 'center' ? (y1 + y2) / 2 - blockH / 2 : xf.v === 'top' ? y1 + 2.5 : y2 - 2 - blockH;
    top = Math.max(y1 + 1.5, Math.min(top, y2 - 1.5 - blockH));
    lines.forEach((ln, li) => {
      const M = lineM[li]; const base = top + M.a;
      let tx = align === 'center' || align === 'centerContinuous' ? (x1 + x2) / 2 - M.w / 2 : align === 'right' ? x2 - (ln.some(([q]) => THAANA.test(q)) ? 6 : 3) - M.w : x1 + 3;
      tx = Math.max(x1 + 2, tx);
      ln.forEach(([s, f], i) => {
        if (!s) return;
        g.font = fontOf(f);
        g.direction = THAANA.test(s) ? 'rtl' : 'ltr';
        g.textAlign = g.direction === 'rtl' ? 'right' : 'left';
        const w = g.measureText(s).width;
        g.fillText(s, g.direction === 'rtl' ? tx + w : tx, base);
        if (font.u && !c.rich) g.fillRect(tx, base + 1.5, w, 0.8);
        tx += w + gap(ln, i);
      });
      top += M.a + M.d + 1.5;
    });
    g.restore();
  }
  // borders
  const BW = { thin: 0.8, hair: 0.5, dotted: 0.6, dashed: 0.6, medium: 1.6, thick: 2.4, double: 2.2, mediumDashed: 1.6 };
  g.fillStyle = '#000';
  const edge = (style, x, y0, w, h) => { if (!style) return; g.fillRect(x, y0, w, h); };
  // which merged box a cell belongs to (inner edges of a merged box are not drawn, as in Excel)
  const boxOf = {};
  for (const m of Object.values(mergeAt)) for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) boxOf[COLS[c] + r] = m;
  for (const row of L.rows) for (const c of row.cells) {
    const b = PV.borders[(PV.xf[c.s] || {}).b] || [];
    const ci = COLS.indexOf(c.col); if (ci < 0) continue;
    const x1 = xs[ci], x2 = xs[ci + 1], y1 = ys[row.r], y2 = ys[row.r + 1];
    let [l, r, tp, bt] = b;
    const box = boxOf[c.col + row.r];
    if (box) { if (ci > box.c1) l = ''; if (ci < box.c2) r = ''; if (row.r > box.r1) tp = ''; if (row.r < box.r2) bt = ''; }
    if (l) edge(l, x1 - BW[l] / 2, y1, BW[l] || 0.8, y2 - y1);
    if (r) edge(r, x2 - BW[r] / 2, y1, BW[r] || 0.8, y2 - y1);
    if (tp) edge(tp, x1, y1 - BW[tp] / 2, x2 - x1, BW[tp] || 0.8);
    if (bt) edge(bt, x1, y2 - BW[bt] / 2, x2 - x1, BW[bt] || 0.8);
  }
  return cv;
}

// One-page A4 PDF holding the drawn voucher as a sharp image
export async function pvPdf(v) {
  await loadPvFonts();
  if (document.fonts?.load) await Promise.all(['bold 13px "IHC Faruma"', '15px "Calibri"', '15px "Carlito"'].map((f) => document.fonts.load(f).catch(() => {})));
  const cv = pvCanvas(v, 3.2);
  const jpg = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.92));
  const img = new Uint8Array(await jpg.arrayBuffer());
  const pw = 595.28, ph = 841.89, m = 18;
  const k = Math.min((pw - m * 2) / cv.width, (ph - m * 2) / cv.height);
  const w = cv.width * k, h = cv.height * k, x = (pw - w) / 2, y = ph - m - h;
  const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    null,
    `<< /Title (Payment Voucher ${String(v.pvNo || '').replace(/[()\\]/g, '')}) /Producer (IHC) >>`,
  ];
  const parts = []; let pos = 0; const offs = [];
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  objs.forEach((o, i) => {
    offs[i] = pos;
    if (o === null) { push(`${i + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`); push(img); push('\nendstream\nendobj\n'); }
    else push(`${i + 1} 0 obj\n${o}\nendobj\n`);
  });
  const xref = pos;
  push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

// Print on A4 from this device: the drawn voucher goes into a hidden frame and the browser's print window opens
export async function pvPrint(v) {
  await loadPvFonts();
  if (document.fonts?.load) await Promise.all(['bold 13px "IHC Faruma"', '15px "Calibri"', '15px "Carlito"'].map((f) => document.fonts.load(f).catch(() => {})));
  const url = pvCanvas(v, 3.2).toDataURL('image/png');
  document.getElementById('pvPrintFrame')?.remove();
  const fr = document.createElement('iframe');
  fr.id = 'pvPrintFrame'; fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1;
  fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(fr);
  const d = fr.contentDocument;
  d.open();
  d.write(`<!DOCTYPE html><html><head><title>Payment Voucher ${String(v.pvNo || '').replace(/[<>&"]/g, '')}</title><style>@page{size:A4 portrait;margin:8mm}html,body{margin:0;padding:0;background:#fff}img{display:block;width:100%;height:auto}</style></head><body><img alt=""></body></html>`);
  d.close();
  const img = d.querySelector('img');
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Could not prepare the page for printing')); img.src = url; });
  fr.contentWindow.focus();
  fr.contentWindow.print();
}
