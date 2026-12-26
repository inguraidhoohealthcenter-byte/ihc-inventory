// Staff fund payment voucher for IHC Inventory: its own simple form (not the government PV form).
// A payment is either for materials (item, quantity, unit price) or for an event (event details + expenses).
//
// model = {
//   org: [line1, line2], no, date, paidTo, kind: 'materials' | 'event', purpose,
//   event: { name, date, place },
//   items: [{ desc, qty, unit, amount }],
//   total, words, sigs: [{ label, name, designation }]
// }

import { logoReady, getLogo } from './xlsx.js';
import { pdfTools } from './roster-export.js';

const { textW, pdfStr, rgb, bin, wrap, FONT_NAME, FONT_REF, download } = pdfTools;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtD = (d) => { if (!d) return ''; const [y, m, dd] = String(d).split('-'); return `${+dd} ${MONTHS[+m - 1]} ${y}`; };
const num = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const KIND = { materials: 'Materials', event: 'Event' };
const lineAmount = (it, kind) => (kind === 'materials' && it.qty !== '' && it.unit !== '' && it.qty != null && it.unit != null
  ? Math.round((Number(it.qty) || 0) * (Number(it.unit) || 0) * 100) / 100 : Math.round((Number(it.amount) || 0) * 100) / 100);
export const sfLines = (items, kind) => (items || []).filter((it) => String(it.desc || '').trim() || lineAmount(it, kind)).map((it) => ({ ...it, amount: lineAmount(it, kind) }));
export const sfTotal = (items, kind) => Math.round(sfLines(items, kind).reduce((a, it) => a + it.amount, 0) * 100) / 100;

// ----------------------------------------------------------------- HTML (preview and print)
export function sfHtml(m) {
  const lines = sfLines(m.items, m.kind);
  const mat = m.kind === 'materials';
  return `<div class="sfv">
  <div class="sfv-top"><div><b>${esc(m.org[0])}</b><br>${esc(m.org[1])}</div><div class="sfv-no"><span>No.</span> <b>${esc(m.no)}</b><br><span>Date</span> ${esc(fmtD(m.date))}</div></div>
  <h2>STAFF FUND PAYMENT VOUCHER</h2>
  <table class="sfv-info">
    <tr><th>Paid to</th><td colspan="3">${esc(m.paidTo)}</td></tr>
    <tr><th>Payment for</th><td>${KIND[m.kind] || ''}</td><th>Purpose</th><td>${esc(m.purpose)}</td></tr>
    ${mat ? '' : `<tr><th>Event</th><td>${esc(m.event?.name)}</td><th>Event date</th><td>${esc(fmtD(m.event?.date))}</td></tr>
    <tr><th>Place</th><td colspan="3">${esc(m.event?.place)}</td></tr>`}
  </table>
  <table class="sfv-items"><thead><tr><th style="width:34px">#</th><th>${mat ? 'Item' : 'Expense'}</th>${mat ? '<th class="n" style="width:60px">Qty</th><th class="n" style="width:100px">Unit price</th>' : ''}<th class="n" style="width:110px">Amount (MVR)</th></tr></thead><tbody>
    ${lines.length ? lines.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.desc)}</td>${mat ? `<td class="n">${esc(it.qty)}</td><td class="n">${it.unit !== '' && it.unit != null ? num(it.unit) : ''}</td>` : ''}<td class="n">${num(it.amount)}</td></tr>`).join('') : `<tr><td colspan="${mat ? 5 : 3}" class="sfv-empty">No items yet</td></tr>`}
  </tbody><tfoot><tr><th colspan="${mat ? 4 : 2}" class="n">Total</th><th class="n">${num(m.total)}</th></tr></tfoot></table>
  <div class="sfv-words"><span>Amount in words:</span> ${esc(m.words)}</div>
  <div class="sfv-sigs">${m.sigs.map((g) => `<div><div class="sfv-line"></div><b>${esc(g.label)}</b><div>${esc(g.name) || '&nbsp;'}</div><div class="sfv-des">${esc(g.designation) || '&nbsp;'}</div><div class="sfv-des">Date: ________________</div></div>`).join('')}</div>
</div>`;
}
export const SF_CSS = `.sfv{font:12px/1.4 Calibri,Arial,sans-serif;color:#111;background:#fff;padding:18px 20px}
.sfv-top{display:flex;justify-content:space-between;gap:12px}.sfv-no{text-align:right}.sfv-no span{color:#555}
.sfv h2{text-align:center;font-size:16px;letter-spacing:.5px;margin:14px 0 10px;text-decoration:underline}
.sfv table{width:100%;border-collapse:collapse;margin-bottom:10px}.sfv th,.sfv td{border:1px solid #444;padding:5px 7px;text-align:left;vertical-align:top;font-size:12px;color:#111;background-clip:padding-box}
.sfv th{text-transform:none;letter-spacing:0;font-weight:700}
.sfv-info th{background:#E2EFDA;width:110px}.sfv-items thead th{background:#A9D18E}.sfv-items tfoot th{background:#F2F2F2}
.sfv .n{text-align:right}.sfv-empty{text-align:center;color:#888}.sfv-words{margin:4px 0 26px}.sfv-words span{color:#555}
.sfv-sigs{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.sfv-line{border-bottom:1px solid #444;height:34px;margin-bottom:4px}.sfv-des{color:#555;font-size:11px}`;

export function sfPrint(m) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(f);
  const d = f.contentDocument;
  d.open();
  d.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(m.no)}</title><style>@page{size:A4;margin:14mm}body{margin:0}${SF_CSS}.sfv{padding:0}</style></head><body>${sfHtml(m)}</body></html>`);
  d.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 250);
}

// ----------------------------------------------------------------- PDF (A4 portrait)
export async function sfPdf(m) {
  await logoReady;
  const logo = getLogo();
  const PW = 595, PH = 842, M = 40, UW = PW - 2 * M;
  const pages = [];
  let ops;
  const Y = (y) => (PH - y).toFixed(2);
  const fill = (hex) => ops.push(`${rgb(hex)} rg`);
  const stroke = (hex) => ops.push(`${rgb(hex)} RG`);
  const rect = (x, y, w, h, mode) => ops.push(`${x.toFixed(2)} ${Y(y + h)} ${w.toFixed(2)} ${h.toFixed(2)} re ${mode}`);
  const line = (x1, y1, x2, y2, w = 0.6) => ops.push(`${w} w ${x1.toFixed(2)} ${Y(y1)} m ${x2.toFixed(2)} ${Y(y2)} l S`);
  const text = (s, x, y, font = 'H', size = 9.5, color = '111111') => { if (s === '' || s == null) return; fill(color); ops.push(`BT /${FONT_REF[font]} ${size} Tf ${x.toFixed(2)} ${Y(y)} Td ${pdfStr(String(s))} Tj ET`); };
  const right = (s, x, y, font, size, color) => text(s, x - textW(String(s), font || 'H', size || 9.5), y, font, size, color);
  const center = (s, cx, y, font, size) => text(s, cx - textW(String(s), font, size) / 2, y, font, size);
  const cell = (x, y, w, h, bg) => { if (bg) { fill(bg); rect(x, y, w, h, 'f'); } stroke('444444'); ops.push('0.6 w'); rect(x, y, w, h, 'S'); };
  const newPage = () => { ops = []; pages.push(ops); return M; };

  let y = newPage();
  text(m.org[0], M, y + 10, 'HB', 10); text(m.org[1], M, y + 23, 'H', 9);
  if (logo) { const ih = 40, iw = ih * logo.w / logo.h; ops.push(`q ${iw.toFixed(2)} 0 0 ${ih} ${(PW / 2 - iw / 2).toFixed(2)} ${Y(y - 6 + ih)} cm /Im1 Do Q`); }
  right(`No.  ${m.no}`, PW - M, y + 10, 'HB', 10); right(`Date  ${fmtD(m.date)}`, PW - M, y + 23, 'H', 9);
  y += 58;
  const title = 'STAFF FUND PAYMENT VOUCHER', tw = textW(title, 'HB', 14);
  center(title, PW / 2, y, 'HB', 14); stroke('111111'); line(PW / 2 - tw / 2, y + 3, PW / 2 + tw / 2, y + 3, 0.8);
  y += 16;

  // details block
  const LW = 92, half = UW / 2;
  const infoRow = (cells) => {
    const h = Math.max(20, ...cells.map(([, v, w]) => 8 + 12 * wrap(v || '', 'H', 9.5, w - LW - 10).length));
    let x = M;
    for (const [label, value, w] of cells) {
      cell(x, y, LW, h, 'E2EFDA'); text(label, x + 6, y + 14, 'HB', 9.5);
      cell(x + LW, y, w - LW, h); wrap(value || '', 'H', 9.5, w - LW - 10).forEach((l, i) => text(l, x + LW + 6, y + 14 + i * 12));
      x += w;
    }
    y += h;
  };
  infoRow([['Paid to', m.paidTo, UW]]);
  infoRow([['Payment for', KIND[m.kind] || '', half], ['Purpose', m.purpose, half]]);
  if (m.kind === 'event') { infoRow([['Event', m.event?.name, half], ['Event date', fmtD(m.event?.date), half]]); infoRow([['Place', m.event?.place, UW]]); }
  y += 12;

  // items
  const mat = m.kind === 'materials';
  const cols = mat ? [['#', 26], ['Item', UW - 26 - 50 - 85 - 95], ['Qty', 50], ['Unit price', 85], ['Amount (MVR)', 95]] : [['#', 26], ['Expense', UW - 26 - 95], ['Amount (MVR)', 95]];
  const head = () => { let x = M; for (const [h, w] of cols) { cell(x, y, w, 20, 'A9D18E'); (h === '#' || h === 'Item' || h === 'Expense' ? text : (s, xx, yy, f, sz) => right(s, xx + w - 12, yy, f, sz))(h, x + 6, y + 14, 'HB', 9.5); x += w; } y += 20; };
  head();
  const lines = sfLines(m.items, m.kind);
  lines.forEach((it, i) => {
    const descW = cols[1][1] - 12, dl = wrap(it.desc || '', 'H', 9.5, descW), h = Math.max(18, 6 + dl.length * 12);
    if (y + h > PH - 170) { y = newPage(); head(); }
    let x = M;
    const vals = mat ? [String(i + 1), null, it.qty === '' || it.qty == null ? '' : String(it.qty), it.unit === '' || it.unit == null ? '' : num(it.unit), num(it.amount)] : [String(i + 1), null, num(it.amount)];
    cols.forEach(([, w], c) => {
      cell(x, y, w, h);
      if (c === 1) dl.forEach((l, k) => text(l, x + 6, y + 13 + k * 12));
      else if (c === 0) text(vals[c], x + 6, y + 13);
      else right(vals[c], x + w - 6, y + 13);
      x += w;
    });
    y += h;
  });
  const lw = UW - cols[cols.length - 1][1];
  cell(M, y, lw, 20, 'F2F2F2'); right('Total', M + lw - 6, y + 14, 'HB', 10);
  cell(M + lw, y, cols[cols.length - 1][1], 20, 'F2F2F2'); right(num(m.total), PW - M - 6, y + 14, 'HB', 10);
  y += 32;
  const wl = wrap(`Amount in words: ${m.words}`, 'H', 9.5, UW);
  wl.forEach((l, i) => text(l, M, y + i * 12));
  y += wl.length * 12 + 40;

  // signatures
  if (y > PH - 110) y = newPage() + 20;
  const sw = (UW - 2 * 18) / 3;
  m.sigs.forEach((g, i) => {
    const x = M + i * (sw + 18);
    stroke('444444'); line(x, y, x + sw, y);
    text(g.label, x, y + 13, 'HB', 9.5); text(g.name, x, y + 26, 'H', 9.5); text(g.designation, x, y + 38, 'H', 8.5, '555555'); text('Date: ____________', x, y + 52, 'H', 8.5, '555555');
  });
  pages.forEach((p, i) => { ops = p; if (pages.length > 1) right(`Page ${i + 1} of ${pages.length}`, PW - M, PH - 20, 'H', 7.5, '666666'); });

  // assemble
  const n = pages.length, fontBase = 3 + 2 * n, imgId = fontBase + 4;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`];
  pages.forEach((p, i) => {
    const content = p.join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 ${fontBase} 0 R /F2 ${fontBase + 1} 0 R /F3 ${fontBase + 2} 0 R /F4 ${fontBase + 3} 0 R >>${logo ? ` /XObject << /Im1 ${imgId} 0 R >>` : ''} >> /Contents ${4 + 2 * i} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objs.push(...['H', 'HB', 'TB', 'HBO'].map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${FONT_NAME[f]} /Encoding /WinAnsiEncoding >>`));
  if (logo) objs.push(`<< /Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.bytes.length} >>\nstream\n${bin(logo.bytes)}\nendstream`);
  objs.push(`<< /Title ${pdfStr('Staff fund payment voucher ' + m.no)} /Producer (IHC Inventory) >>`);
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return new Blob([bytes], { type: 'application/pdf' });
}
export { download };
