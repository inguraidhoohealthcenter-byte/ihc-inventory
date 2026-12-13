// Duty roster exports for IHC Inventory: a PDF and an Excel file that look like the roster in the app.
// Both are built from a "model": the roster table as merged cells, plus heading, shift key boxes and signatures.
//
// model = {
//   org: [line1, line2], title, period, nrows,
//   cells: [{ r, c, rs, cs, text, k }],   // r/c are table positions (rows 0–1 are the two header rows; 9 columns)
//   legend: [{ title, lines: [] }], note, sigs: [{ label, name, title }]
// }
// Cell kinds (k): h header, hf Friday header, des designation, name, c cell, cf Friday cell, off, leave,
// oc on-call text, x extra-row cell, xoc extra on-call cell, xl extra-row label,
// cl duty-count label, cc duty-count shift name, cn duty-count number, ct duty-count total.

import { zip, xmlEsc, colName, logoReady, getLogo, logoAtRight, jpegSize, placeAt, colPx } from './xlsx.js';

// Signature picture (JPEG data URL from Roster settings) -> { bytes, w, h }
function sigImage(g) {
  if (!g || typeof g.image !== 'string' || !g.image.startsWith('data:image/jpeg;base64,')) return null;
  try {
    const raw = atob(g.image.split(',')[1]);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const size = jpegSize(bytes);
    return size ? { bytes, ...size } : null;
  } catch { return null; }
}

const COLORS = {
  hol: 'FFC7CE',
  green: 'A9D18E', off: 'F8CBAD', leave: 'FFF2CC', extra: 'E7E6E6', fri: 'F1F1F1',
  red: 'C0392B', darkGreen: '2E6B2E', text: '111111', border: '555555', count: 'DDEBF7', countDark: 'BDD7EE',
};
const FILL = { h: 'green', hf: 'green', hh: 'hol', cf: 'fri', off: 'off', leave: 'leave', x: 'extra', xoc: 'extra', xl: 'extra', cl: 'count', cc: 'count', cn: 'count', ct: 'countDark' };
const TEXT = { hf: 'red', hh: 'red', oc: 'red', xoc: 'red', xl: 'red', x: 'darkGreen' };
const BOLD = new Set(['h', 'hf', 'hh', 'leave', 'oc', 'xl', 'cl', 'cc', 'ct']);

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ===================================================================== Excel
function styleBook() {
  const fonts = ['<font><sz val="10"/><color rgb="FF111111"/><name val="Calibri"/><family val="2"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const seen = new Map();
  const idx = (list, xml) => { let i = list.indexOf(xml); if (i < 0) { list.push(xml); i = list.length - 1; } return i; };
  return {
    // o: { b, i, u, sz, color, font, fill, border: 'all'|'top'|'bottom'|null, h, v, wrap }
    get(o) {
      const key = JSON.stringify(o);
      if (seen.has(key)) return seen.get(key);
      const font = `<font>${o.b ? '<b/>' : ''}${o.i ? '<i/>' : ''}${o.u ? '<u/>' : ''}<sz val="${o.sz || 10}"/><color rgb="FF${o.color || COLORS.text}"/><name val="${o.font || 'Calibri'}"/><family val="${o.font ? 1 : 2}"/></font>`;
      const fill = o.fill ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${o.fill}"/><bgColor indexed="64"/></patternFill></fill>` : fills[0];
      const line = (side) => (o.border === 'all' || o.border === side ? `<${side} style="${(o.thick && o.border === 'all') || (o.topThick && side === 'top') || (o.leftThick && side === 'left') ? 'medium' : 'thin'}"><color rgb="FF${(o.leftThick && side === 'left' && o.bcThick) || o.bc || COLORS.border}"/></${side}>` : `<${side}/>`);
      const border = o.border ? `<border>${line('left')}${line('right')}${line('top')}${line('bottom')}<diagonal/></border>` : borders[0];
      const f = idx(fonts, font), fi = idx(fills, fill), bo = idx(borders, border);
      xfs.push(`<xf numFmtId="49" fontId="${f}" fillId="${fi}" borderId="${bo}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${o.h || 'center'}" vertical="${o.v || 'center'}"${o.wrap ? ' wrapText="1"' : ''}${o.h === 'left' && o.border ? ' indent="1"' : ''}/></xf>`);
      seen.set(key, xfs.length - 1);
      return xfs.length - 1;
    },
    xml() {
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="${fonts.length}">${fonts.join('')}</fonts>
<fills count="${fills.length}">${fills.join('')}</fills>
<borders count="${borders.length}">${borders.join('')}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
    },
  };
}

export async function downloadRosterXlsx(model, filename, sheetName = 'Roster') {
  await logoReady;
  const st = styleBook();
  const rows = new Map(); // excel row -> Map(col -> xml)
  const heights = new Map();
  const merges = [];
  const put = (r, c, text, s) => {
    if (!rows.has(r)) rows.set(r, new Map());
    const ref = colName(c) + r;
    rows.get(r).set(c, text === '' || text == null
      ? `<c r="${ref}" s="${s}"/>`
      : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(text)}</t></is></c>`);
  };
  const block = (r, c, rs, cs, text, s) => {
    for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) put(r + i, c + j, i === 0 && j === 0 ? text : '', s);
    if (rs > 1 || cs > 1) merges.push(`${colName(c)}${r}:${colName(c + cs - 1)}${r + rs - 1}`);
  };

  // Heading
  const small = st.get({ b: true, sz: 9, h: 'left' });
  put(1, 0, model.org[0], small);
  put(2, 0, model.org[1], small);
  block(1, 2, 2, 7, model.title, st.get({ b: true, u: true, sz: model.title.length > 40 ? 13 : 14, font: 'Times New Roman' }));
  put(3, 0, model.period, st.get({ b: true, i: true, sz: 9, h: 'left' }));
  heights.set(1, 22); heights.set(2, 22);

  // Table
  const TOP = 5;
  // a clear line between designation groups (and before each extra row label)
  const groupRows = new Set(model.cells.filter((c) => (c.k === 'des' || c.k === 'xl') && c.r > 2).map((c) => c.r));
  for (const cell of model.cells) {
    const k = cell.k;
    const s = st.get({ topThick: groupRows.has(cell.r) || undefined,
      b: BOLD.has(k), sz: k === 'xl' ? 9 : 10,
      color: COLORS[TEXT[k] || 'text'], fill: FILL[k] ? COLORS[FILL[k]] : null, border: 'all',
      h: k === 'name' ? 'left' : 'center', wrap: k === 'des' || k === 'xl' || k === 'h' || k === 'cl',
    });
    block(TOP + cell.r, cell.c, cell.rs, cell.cs, cell.text, s);
  }
  for (let r = 0; r < model.nrows; r++) heights.set(TOP + r, r < 2 ? 18 : 19);
  let y = TOP + model.nrows + 2;

  // Shift key boxes, up to three side by side
  const spans = { 1: [[3, 3]], 2: [[1, 3], [5, 3]], 3: [[1, 2], [3, 3], [6, 3]] };
  for (let i = 0; i < model.legend.length; i += 3) {
    const group = model.legend.slice(i, i + 3);
    const lay = spans[group.length];
    let tallest = 0;
    group.forEach((b, gi) => {
      const [c, cs] = lay[gi];
      block(y, c, 1, cs, b.title, st.get({ b: true, sz: 9, fill: COLORS.green, border: 'all', wrap: true }));
      b.lines.forEach((l, li) => block(y + 1 + li, c, 1, cs, l, st.get({ sz: 9, border: 'all' })));
      tallest = Math.max(tallest, b.lines.length + 1);
    });
    y += tallest + 1;
  }
  if (model.note) { block(y, 0, 1, 9, model.note, st.get({ sz: 9 })); y += 1; }

  // Signatures
  y += 2;
  // three blocks with an empty column between them: A–B, D–F, H–I
  const sigCols = [[0, 2], [3, 3], [7, 2]];
  model.sigs.forEach((g, i) => {
    const [c, cs] = sigCols[i] || sigCols[2];
    block(y, c, 1, cs, '', st.get({ border: 'bottom' }));
    block(y + 1, c, 1, cs, g.label ? g.label + ':' : '', st.get({ b: true, sz: 9 }));
    block(y + 2, c, 1, cs, g.name, st.get({ sz: 9, wrap: true }));
    block(y + 3, c, 1, cs, g.title, st.get({ sz: 9, wrap: true }));
  });
  const sigImgs = model.sigs.map(sigImage);
  heights.set(y, sigImgs.some(Boolean) ? 46 : 30); heights.set(y + 3, 26);
  const lastRow = y + 3;

  const widths = [20, 28, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5];
  // signature pictures sit just above the signature line, centred in their block
  const sigPics = sigImgs.map((im, i) => {
    if (!im) return null;
    const [c, cs] = sigCols[i] || sigCols[2];
    const span = widths.slice(c, c + cs).reduce((a, w) => a + colPx(w), 0);
    const h = 52, w = Math.min(Math.round(h * im.w / im.h), span - 6);
    const hh = Math.round(w * im.h / im.w);
    return { bytes: im.bytes, w, h: hh, row: y - 1, rowOffPx: Math.max(0, 58 - hh), ...placeAt(widths, c, (span - w) / 2), name: `Signature ${i + 1}` };
  });
  // Health centre logo + emblem in the top-right corner, as on the roster in the app
  const logo = logoAtRight(widths, 8, 54, 1, sigPics);
  const sheetData = [...rows.keys()].sort((a, b) => a - b).map((r) => {
    const cells = [...rows.get(r).entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x).join('');
    return `<row r="${r}"${heights.has(r) ? ` ht="${heights.get(r)}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:I${lastRow}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${sheetData}</sheetData>
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<printOptions horizontalCentered="1"/>
<pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/>
${logo ? logo.sheetTag : ''}
</worksheet>`;
  const name = xmlEsc(sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${logo ? logo.contentTypes : ''}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: st.xml() },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    ...(logo ? logo.files : []),
  ];
  const blob = zip(files);
  if (typeof document !== 'undefined') download(blob, filename);
  return blob;
}

// ===================================================================== PDF
// bytes -> one character per byte (the PDF is assembled as a byte string)
const bin = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 8192) t += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return t; };
// Standard PDF fonts (no embedding). Widths per 1000 units for characters 32–126, plus a few WinAnsi extras.
const METRICS = {"H":{"a":[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584],"x":{"133":1000,"146":222,"149":350,"150":556,"151":1000,"169":737,"174":737,"183":278}},"HB":{"a":[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584],"x":{"133":1000,"146":278,"149":350,"150":556,"151":1000,"169":737,"174":737,"183":278}},"TB":{"a":[250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520],"x":{"133":1000,"146":333,"149":350,"150":500,"151":1000,"169":747,"174":747,"183":250}}};
METRICS.HBO = METRICS.HB;
const FONT_NAME = { H: 'Helvetica', HB: 'Helvetica-Bold', TB: 'Times-Bold', HBO: 'Helvetica-BoldOblique' };
const FONT_REF = { H: 'F1', HB: 'F2', TB: 'F3', HBO: 'F4' };
const WIN = { '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '·': 0xb7, '©': 0xa9, '®': 0xae };
const code = (ch) => { const c = ch.codePointAt(0); return c >= 32 && c < 127 ? c : WIN[ch] ?? (c >= 160 && c <= 255 ? c : 63); };
const charW = (font, c) => (c >= 32 && c < 127 ? METRICS[font].a[c - 32] : METRICS[font].x[c] ?? 556);
const textW = (s, font, size) => [...String(s)].reduce((w, ch) => w + charW(font, code(ch)), 0) * size / 1000;
const pdfStr = (s) => '(' + [...String(s)].map((ch) => { const c = code(ch); const t = String.fromCharCode(c); return t === '(' || t === ')' || t === '\\' ? '\\' + t : t; }).join('') + ')';
const rgb = (hex) => [0, 2, 4].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
function wrap(text, font, size, width) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (textW(t, font, size) <= width || !cur) cur = t; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

export async function downloadRosterPdf(model, filename) {
  await logoReady;
  const logo = getLogo();
  const PW = 842, PH = 595, M = 28;
  const UW = PW - 2 * M;
  const ops = [];
  const Y = (y) => (PH - y).toFixed(2);
  const fill = (hex) => ops.push(`${rgb(hex)} rg`);
  const stroke = (hex) => ops.push(`${rgb(hex)} RG`);
  const rect = (x, y, w, h, mode) => ops.push(`${x.toFixed(2)} ${Y(y + h)} ${w.toFixed(2)} ${h.toFixed(2)} re ${mode}`);
  const line = (x1, y1, x2, y2, w = 0.5) => ops.push(`${w} w ${x1.toFixed(2)} ${Y(y1)} m ${x2.toFixed(2)} ${Y(y2)} l S`);
  const text = (s, x, y, font, size, color = COLORS.text) => {
    if (s === '' || s == null) return;
    fill(color);
    ops.push(`BT /${FONT_REF[font]} ${size} Tf ${x.toFixed(2)} ${Y(y)} Td ${pdfStr(s)} Tj ET`);
  };
  const center = (s, cx, y, font, size, color) => text(s, cx - textW(s, font, size) / 2, y, font, size, color);

  // ----- heading
  let y = M;
  text(model.org[0], M, y + 8, 'HB', 7.5);
  text(model.org[1], M, y + 17, 'HB', 7.5);
  let tsize = 13;
  while (textW(model.title, 'TB', tsize) > UW - 300 && tsize > 9) tsize -= 0.5;
  const tw = textW(model.title, 'TB', tsize);
  center(model.title, PW / 2, y + 15, 'TB', tsize);
  stroke(COLORS.text); line(PW / 2 - tw / 2, y + 17, PW / 2 + tw / 2, y + 17, 0.8);
  // health centre logo + emblem in the top-right corner
  if (logo) {
    const ih = 34, iw = ih * logo.w / logo.h, ix = PW - M - iw, iy = y - 4;
    ops.push(`q ${iw.toFixed(2)} 0 0 ${ih} ${ix.toFixed(2)} ${Y(iy + ih)} cm /Im1 Do Q`);
  }
  text(model.period, M, y + 31, 'HBO', 7.5);

  // ----- table geometry
  const top = y + 36;
  const cw = [95, 140]; const dayW = (UW - 235) / 7;
  for (let i = 0; i < 7; i++) cw.push(dayW);
  const cx = [M]; cw.forEach((w, i) => cx.push(cx[i] + w));
  const legendRows = Math.max(0, ...model.legend.map((b) => b.lines.length + 1));
  const footer = (legendRows ? legendRows * 11 + 18 : 0) + (model.note ? 12 : 0) + 78;
  const bodyRows = model.nrows - 2;
  const headH = 14;
  const rowH = bodyRows ? Math.max(9, Math.min(17, (PH - M - top - 2 * headH - footer) / bodyRows)) : 17;
  const ry = [top, top + headH];
  for (let i = 2; i <= model.nrows; i++) ry.push(ry[i - 1] + (i - 1 < 2 ? headH : rowH));
  const fs = Math.min(8, rowH * 0.55);

  for (const c of model.cells) {
    const x = cx[c.c], w = cx[c.c + c.cs] - x;
    const y0 = ry[c.r], h = ry[c.r + c.rs] - y0;
    if (FILL[c.k]) { fill(COLORS[FILL[c.k]]); rect(x, y0, w, h, 'f'); }
    stroke(COLORS.border); ops.push('0.5 w'); rect(x, y0, w, h, 'S');
    const font = BOLD.has(c.k) ? 'HB' : 'H';
    let size = c.k === 'xl' || c.k === 'cl' ? Math.min(fs, 7.5) : c.k === 'h' || c.k === 'hf' || c.k === 'hh' ? 8 : fs;
    const color = COLORS[TEXT[c.k] || 'text'];
    const pad = 4;
    if (c.k === 'des' || c.k === 'xl' || c.k === 'cl' || (c.k === 'h' && c.rs > 1)) {
      let lines = wrap(c.text, font, size, w - 2 * pad);
      while (lines.length * size * 1.2 > h - 5 && size > 5) { size -= 0.5; lines = wrap(c.text, font, size, w - 2 * pad); }
      const lh = size * 1.2;
      const start = y0 + h / 2 - (lines.length * lh) / 2 + size * 0.85;
      lines.forEach((l, i) => center(l, x + w / 2, start + i * lh, font, size, color));
    } else {
      while (textW(c.text, font, size) > w - 2 * pad && size > 4.5) size -= 0.25;
      const base = y0 + h / 2 + size * 0.35;
      if (c.k === 'name') text(c.text, x + pad, base, font, size, color);
      else center(c.text, x + w / 2, base, font, size, color);
    }
  }
  // a clear line between designation groups (and before each extra row label)
  stroke('222222');
  for (const row of new Set(model.cells.filter((c) => (c.k === 'des' || c.k === 'xl') && c.r > 2).map((c) => c.r))) line(M, ry[row], M + UW, ry[row], 1.3);
  // thicker outline
  const tableBottom = ry[model.nrows];
  stroke('333333'); ops.push('1.2 w'); rect(M, top, UW, tableBottom - top, 'S');

  // ----- shift key boxes
  y = tableBottom + 14;
  if (model.legend.length) {
    const ls = 7.5, lh = 11;
    const widths = model.legend.map((b) => Math.max(textW(b.title, 'HB', ls), ...b.lines.map((l) => textW(l, 'H', ls))) + 18);
    const gap = 12;
    const total = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);
    let x = PW / 2 - total / 2;
    model.legend.forEach((b, i) => {
      const w = widths[i];
      fill(COLORS.green); rect(x, y, w, lh, 'f');
      stroke(COLORS.border); ops.push('0.5 w');
      rect(x, y, w, lh, 'S');
      center(b.title, x + w / 2, y + lh - 3, 'HB', ls);
      b.lines.forEach((l, li) => { rect(x, y + lh * (li + 1), w, lh, 'S'); center(l, x + w / 2, y + lh * (li + 2) - 3, 'H', ls); });
      stroke('333333'); ops.push('1 w'); rect(x, y, w, lh * (b.lines.length + 1), 'S');
      x += w + gap;
    });
    y += legendRows * lh + 6;
  }
  if (model.note) { center(model.note, PW / 2, y + 8, 'H', 7.5); y += 12; }

  // ----- signatures
  y = Math.min(y + 50, PH - M - 44);
  const sigImgs = model.sigs.map(sigImage);
  if (sigImgs.some(Boolean)) y = Math.min(y + 24, PH - M - 44);
  model.sigs.forEach((g, i) => {
    const mid = M + UW / 6 + (i * UW) / 3;
    const im = sigImgs[i];
    if (im) {
      // the signature picture, standing on the line
      let ih = 32, iw = ih * im.w / im.h;
      if (iw > 120) { iw = 120; ih = iw * im.h / im.w; }
      ops.push(`q ${iw.toFixed(2)} 0 0 ${ih.toFixed(2)} ${(mid - iw / 2).toFixed(2)} ${Y(y - 1)} cm /Sg${i} Do Q`);
    }
    stroke('444444'); line(mid - 60, y, mid + 60, y, 0.6);
    center(g.label ? g.label + ':' : '', mid, y + 10, 'HB', 7.5);
    center(g.name, mid, y + 19, 'H', 7.5);
    center(g.title, mid, y + 28, 'H', 7.5);
  });

  // ----- assemble the PDF file
  const content = ops.join('\n');
  // pictures: the logos (Im1) and any signatures (Sg0..Sg2), numbered after the fonts
  const xobjs = [...(logo ? [['Im1', logo]] : []), ...sigImgs.map((im, i) => (im ? [`Sg${i}`, im] : null)).filter(Boolean)];
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 8 0 R >>${xobjs.length ? ` /XObject << ${xobjs.map(([n], i) => `/${n} ${9 + i} 0 R`).join(' ')} >>` : ''} >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...['H', 'HB', 'TB', 'HBO'].map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${FONT_NAME[f]} /Encoding /WinAnsiEncoding >>`),
    ...xobjs.map(([, im]) => `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n${bin(im.bytes)}\nendstream`),
    `<< /Title ${pdfStr(model.title)} /Producer (IHC Inventory) >>`,
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  const blob = new Blob([bytes], { type: 'application/pdf' });
  if (typeof document !== 'undefined') download(blob, filename);
  return blob;
}

// Shared with the leave plan export (plan-export.js)
export const pdfTools = { textW, pdfStr, rgb, wrap, bin, FONT_NAME, FONT_REF, COLORS, download, styleBook };
