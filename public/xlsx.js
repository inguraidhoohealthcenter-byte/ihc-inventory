// Small, dependency-free .xlsx writer for IHC Inventory reports.
// Produces a styled Excel workbook: title, subtitle, coloured header,
// borders, number/date formats, status colours, totals, freeze panes,
// auto-filter and landscape fit-to-width printing.

const enc = new TextEncoder();
export const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // strip characters that are illegal in XML
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

// ---------- ZIP (store, no compression) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data instanceof Uint8Array ? f.data : enc.encode(f.data);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true);      // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cenSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

// ---------- Emblem (top-right corner of every export) ----------
// Loaded once from /img/emblem.jpg; the exports wait for it (and work without it if it can't load).
let LOGO = null;
function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return null;
}
export const logoReady = typeof fetch === 'function' && typeof location !== 'undefined'
  ? fetch('/img/logos.jpg').then((r) => (r.ok ? r.arrayBuffer() : null)).then((buf) => {
    if (!buf) return;
    const bytes = new Uint8Array(buf); const size = jpegSize(bytes);
    if (size) LOGO = { bytes, ...size };
  }).catch(() => {})
  : Promise.resolve();
export const getLogo = () => LOGO;
// Excel pictures: each { bytes (JPEG), w, h (px), col, row, colOffPx, rowOffPx, name } anchored at a cell.
const EMU = 9525;
export { jpegSize };
export function picturesParts(list) {
  const pics = list.filter(Boolean);
  if (!pics.length) return null;
  const anchor = (p, i) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>${Math.max(0, Math.round(p.colOffPx || 0)) * EMU}</xdr:colOff><xdr:row>${p.row || 0}</xdr:row><xdr:rowOff>${Math.max(0, Math.round(p.rowOffPx || 0)) * EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${p.w * EMU}" cy="${p.h * EMU}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="${xmlEsc(p.name || 'Picture ' + (i + 1))}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${p.w * EMU}" cy="${p.h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
  return {
    contentTypes: '<Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>',
    sheetTag: '<drawing r:id="rIdLogo"/>',
    files: [
      ...pics.map((p, i) => ({ name: `xl/media/image${i + 1}.jpeg`, data: p.bytes })),
      { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>` },
      { name: 'xl/drawings/_rels/drawing1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pics.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.jpeg"/>`).join('')}</Relationships>` },
      { name: 'xl/drawings/drawing1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pics.map(anchor).join('')}</xdr:wsDr>` },
    ],
  };
}
const logoPic = ({ col, row = 0, colOffPx = 0, rowOffPx = 0, heightPx = 50 }) => (LOGO
  ? { bytes: LOGO.bytes, w: Math.round(heightPx * LOGO.w / LOGO.h), h: heightPx, col, row, colOffPx, rowOffPx, name: 'Logos' } : null);
export function logoParts(o) { const p = logoPic(o); return p ? { ...picturesParts([p]), width: p.w } : null; }
// Column width in characters -> pixels (Calibri 11, as Excel does it)
export const colPx = (chars) => Math.floor(chars * 7 + 5);
// A picture `w` px wide placed `offPx` from the left of column `col` (moving into later columns if needed)
export function placeAt(widths, col, offPx) {
  let c = col, off = Math.max(0, offPx);
  while (c < widths.length - 1 && off >= colPx(widths[c])) { off -= colPx(widths[c]); c++; }
  return { col: c, colOffPx: off };
}
// The logos right-aligned against the right edge of column `lastCol`, spreading left over earlier columns if needed.
// `extra` pictures (e.g. signatures) go into the same drawing.
export function logoAtRight(widths, lastCol, heightPx, rowOffPx = 0, extra = []) {
  const first = logoPic({ col: lastCol, heightPx });
  let logo = null;
  if (first) {
    let col = lastCol, room = colPx(widths[lastCol]) - first.w - 4;
    while (room < 0 && col > 0) { col--; room += colPx(widths[col]); }
    logo = logoPic({ col, heightPx, colOffPx: Math.max(0, room), rowOffPx });
  }
  return picturesParts([logo, ...extra]);
}

// ---------- Styles ----------
// Cell styles are generated as kind x tint.
const KINDS = ['text', 'int', 'dec', 'money', 'date'];
const TINTS = ['none', 'alt', 'bad', 'warn', 'total'];
const FILL_FOR = { none: 0, alt: 3, bad: 4, warn: 5, total: 6 };
const NUMFMT_FOR = { text: 49, int: 3, dec: 164, money: 4, date: 165 };
const STYLE = { title: 1, subtitle: 2, header: 3 };
const cellStyle = (kind, tint) => 4 + KINDS.indexOf(kind) * TINTS.length + TINTS.indexOf(tint);

function stylesXml() {
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
  ];
  for (const k of KINDS) {
    for (const t of TINTS) {
      const font = t === 'total' ? 4 : t === 'bad' ? 5 : 0;
      const align = k === 'text' ? '<alignment vertical="top" wrapText="1"/>' : '<alignment vertical="top"/>';
      xfs.push(`<xf numFmtId="${NUMFMT_FOR[k]}" fontId="${font}" fillId="${FILL_FOR[t]}" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`);
    }
  }
  const solid = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.##"/><numFmt numFmtId="165" formatCode="d mmm yyyy"/></numFmts>
<fonts count="6">
<font><sz val="11"/><color rgb="FF15262D"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="16"/><color rgb="FF075955"/><name val="Calibri"/><family val="2"/></font>
<font><i/><sz val="10"/><color rgb="FF5D7079"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF15262D"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="11"/><color rgb="FF9B2C22"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid('0B7A75')}${solid('F3F8F8')}${solid('FBE6E3')}${solid('FDF1DC')}${solid('E3F3F1')}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFD3DDE0"/></left><right style="thin"><color rgb="FFD3DDE0"/></right><top style="thin"><color rgb="FFD3DDE0"/></top><bottom style="thin"><color rgb="FFD3DDE0"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

// ---------- Helpers ----------
export const colName = (i) => {
  let s = '';
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const excelDate = (iso) => {
  const [, y, m, d] = iso.match(ISO_DATE);
  return (Date.UTC(+y, +m - 1, +d) - Date.UTC(1899, 11, 30)) / 86400000;
};
const isMoneyHeader = (h) => /MVR|cost|value/i.test(h);

function guessKind(header, values) {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!present.length) return 'text';
  if (present.every((v) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)))) {
    if (isMoneyHeader(header)) return 'money';
    return present.every((v) => Number.isInteger(Number(v))) ? 'int' : 'dec';
  }
  if (present.every((v) => typeof v === 'string' && ISO_DATE.test(v))) return 'date';
  return 'text';
}

/**
 * Build and download a styled .xlsx file.
 * @param {string} filename  e.g. "ihc-stock-2026-11-29.xlsx"
 * @param {string[]} headers column headers
 * @param {Array<Array>} rows data rows
 * @param {object} opts
 *   title, subtitle, sheet: sheet name,
 *   tint(row) -> 'bad' | 'warn' | null   (row colour)
 *   cellTint(row, colIndex) -> 'bad' | 'warn' | null   (single cell colour)
 *   totals: array of header names to sum in a bold totals row
 */
export async function downloadXLSX(filename, headers, rows, opts = {}) {
  await logoReady;
  const ncol = headers.length;
  const kinds = headers.map((h, i) => (opts.text?.includes(h) ? 'text' : guessKind(h, rows.map((r) => r[i]))));
  const lastCol = colName(ncol - 1);
  const HEAD_ROW = 4;
  const first = HEAD_ROW + 1;
  const last = HEAD_ROW + rows.length;

  const out = [];
  const cell = (ref, style, v, kind) => {
    if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${style}"/>`;
    if (kind === 'date' && ISO_DATE.test(v)) return `<c r="${ref}" s="${style}"><v>${excelDate(v)}</v></c>`;
    if (kind !== 'text' && kind !== 'date' && !isNaN(Number(v))) return `<c r="${ref}" s="${style}"><v>${Number(v)}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  };

  out.push(`<row r="1" ht="26" customHeight="1">${cell('A1', STYLE.title, opts.title || 'Report', 'text')}</row>`);
  out.push(`<row r="2">${cell('A2', STYLE.subtitle, opts.subtitle || '', 'text')}</row>`);
  out.push(`<row r="${HEAD_ROW}" ht="22" customHeight="1">${headers.map((h, i) => cell(colName(i) + HEAD_ROW, STYLE.header, h, 'text')).join('')}</row>`);
  rows.forEach((r, ri) => {
    const rn = first + ri;
    const tint = (opts.tint && opts.tint(r)) || (ri % 2 ? 'alt' : 'none');
    out.push(`<row r="${rn}">${headers.map((_, ci) => cell(colName(ci) + rn, cellStyle(kinds[ci], (opts.cellTint && opts.cellTint(r, ci)) || tint), r[ci], kinds[ci])).join('')}</row>`);
  });
  let totalRow = null;
  if (opts.totals?.length && rows.length) {
    totalRow = last + 1;
    const cells = headers.map((h, ci) => {
      const ref = colName(ci) + totalRow;
      if (opts.totals.includes(h) && kinds[ci] !== 'text' && kinds[ci] !== 'date') {
        return `<c r="${ref}" s="${cellStyle(kinds[ci], 'total')}"><f>SUM(${colName(ci)}${first}:${colName(ci)}${last})</f></c>`;
      }
      return cell(ref, cellStyle('text', 'total'), ci === 0 ? 'Total' : '', 'text');
    });
    out.push(`<row r="${totalRow}">${cells.join('')}</row>`);
  }
  if (!rows.length) out.push(`<row r="${first}">${cell('A' + first, cellStyle('text', 'none'), 'No data for this selection', 'text')}</row>`);

  // Column widths from content
  const widths = headers.map((h, ci) => {
    let w = String(h).length + 2;
    for (const r of rows.slice(0, 500)) {
      const v = r[ci];
      const len = kinds[ci] === 'date' ? 14 : kinds[ci] === 'money' ? String(Number(v || 0).toFixed(2)).length + 4 : String(v ?? '').length + 2;
      if (len > w) w = len;
    }
    return Math.min(Math.max(w, 8), kinds[ci] === 'text' ? 45 : 18);
  });

  // Health centre logo + emblem in the top-right corner (rows 1–3)
  const logo = logoAtRight(widths, ncol - 1, 52, 2);
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${lastCol}${Math.max(totalRow || last, first)}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${HEAD_ROW}" topLeftCell="A${first}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${first}" sqref="A${first}"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${out.join('')}</sheetData>
${rows.length ? `<autoFilter ref="A${HEAD_ROW}:${lastCol}${last}"/>` : ''}
<mergeCells count="2"><mergeCell ref="A1:${lastCol}1"/><mergeCell ref="A2:${lastCol}2"/></mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter>&amp;L${xmlEsc(opts.title || '')}&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter>
${logo ? logo.sheetTag : ''}
</worksheet>`;

  const sheetName = xmlEsc((opts.sheet || 'Report').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${logo ? logo.contentTypes : ''}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${sheetName.replace(/'/g, "''")}'!$${HEAD_ROW}:$${HEAD_ROW}</definedName>${rows.length ? `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''")}'!$A$${HEAD_ROW}:$${lastCol}$${last}</definedName>` : ''}</definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: stylesXml() },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    ...(logo ? logo.files : []),
  ];
  const blob = zip(files);
  if (typeof document === 'undefined') return blob; // for tests
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return blob;
}
