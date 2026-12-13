// Leave plan exports for IHC Inventory: an Excel file and a PDF that look like the year chart in the app.
//
// model = {
//   org: [line1, line2], title, period, year, today,
//   holidays: ['YYYY-MM-DD', ...],
//   groups: [{ name, rows: [{ name, designation, plans: [{ from, to, code, status, note }] }] }],
//   list: [{ staff, designation, roster, code, type, from, to, days, status, note, by, decided }]
// }
// status: 'approved' | 'requested' | 'rejected'

import { zip, xmlEsc, colName, logoReady, getLogo, logoAtRight } from './xlsx.js';
import { pdfTools } from './roster-export.js';

const { textW, pdfStr, rgb, bin, FONT_NAME, FONT_REF, download, styleBook } = pdfTools;

const ST = {
  approved: { fill: '4E9A5B', text: 'FFFFFF', label: 'Approved' },
  requested: { fill: 'FFD966', text: '7F6000', label: 'Requested' },
  rejected: { fill: 'D9D9D9', text: '595959', label: 'Rejected' },
};
const C = { head: 'A9D18E', group: 'E2EFDA', fri: 'F2F2F2', hol: 'FFC7CE', grid: 'D9D9D9', text: '111111', red: 'C0392B', muted: '666666' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const dayList = (year) => { const out = []; for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86400000) out.push(iso(t)); return out; };
const fmt = (d) => { const [y, m, dd] = d.split('-'); return `${+dd} ${MONTHS[+m - 1]} ${y}`; };

// ===================================================================== Excel
export async function downloadPlanXlsx(model, filename) {
  await logoReady;
  const days = dayList(model.year);
  const hol = new Set(model.holidays || []);
  const st = styleBook();
  const sheets = [];

  // ----- sheet 1: the chart, one narrow column per day
  {
    const rows = new Map(), heights = new Map(), merges = [];
    const put = (r, c, text, s) => {
      if (!rows.has(r)) rows.set(r, new Map());
      const ref = colName(c) + r;
      rows.get(r).set(c, text === '' || text == null ? `<c r="${ref}" s="${s}"/>` : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(text)}</t></is></c>`);
    };
    const block = (r, c, rs, cs, text, s) => {
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) put(r + i, c + j, i === 0 && j === 0 ? text : '', s);
      if (rs > 1 || cs > 1) merges.push(`${colName(c)}${r}:${colName(c + cs - 1)}${r + rs - 1}`);
    };
    const D0 = 2; // first day column (A = staff, B = designation)
    const last = D0 + days.length - 1;
    const small = st.get({ b: true, sz: 9, h: 'left' });
    put(1, 0, model.org[0], small);
    put(2, 0, model.org[1], small);
    block(1, D0 + 60, 2, 200, model.title, st.get({ b: true, u: true, sz: 14, font: 'Times New Roman' }));
    put(3, 0, model.period, st.get({ b: true, i: true, sz: 9, h: 'left' }));
    // key
    let kc = D0 + 60;
    for (const k of ['approved', 'requested']) {
      block(3, kc, 1, 4, '', st.get({ fill: ST[k].fill, border: 'all', bc: '808080' }));
      block(3, kc + 5, 1, 14, ST[k].label, st.get({ sz: 9, h: 'left' }));
      kc += 22;
    }
    block(3, kc, 1, 4, '', st.get({ fill: C.hol, border: 'all', bc: '808080' })); block(3, kc + 5, 1, 18, 'Public holiday', st.get({ sz: 9, h: 'left' })); kc += 26;
    block(3, kc, 1, 4, '', st.get({ fill: C.fri, border: 'all', bc: '808080' })); block(3, kc + 5, 1, 10, 'Friday', st.get({ sz: 9, h: 'left' }));
    heights.set(1, 20); heights.set(2, 20);

    const H1 = 5, H2 = 6;
    const hs = st.get({ b: true, sz: 10, fill: C.head, border: 'all', wrap: true });
    block(H1, 0, 2, 1, 'Staff', hs);
    block(H1, 1, 2, 1, 'Designation', hs);
    // month names across their days
    let i = 0;
    while (i < days.length) {
      const m = days[i].slice(5, 7);
      let j = i; while (j + 1 < days.length && days[j + 1].slice(5, 7) === m) j++;
      block(H1, D0 + i, 1, j - i + 1, MONTHS[+m - 1], st.get({ b: true, sz: 10, fill: C.head, border: 'all', leftThick: true, bcThick: '333333' }));
      i = j + 1;
    }
    days.forEach((d, k) => {
      const dow = new Date(d + 'T00:00:00Z').getUTCDay();
      put(H2, D0 + k, String(+d.slice(8)), st.get({ sz: 6, fill: hol.has(d) ? C.hol : dow === 5 ? C.fri : C.head, color: hol.has(d) || dow === 5 ? C.red : C.text, border: 'all', bc: '999999', leftThick: d.endsWith('-01') || undefined, bcThick: '333333' }));
    });
    heights.set(H1, 16); heights.set(H2, 13);

    let r = H2 + 1;
    for (const g of model.groups) {
      block(r, 0, 1, last + 1, g.name, st.get({ b: true, sz: 10, fill: C.group, border: 'all', bc: '999999', h: 'left' }));
      heights.set(r, 16); r++;
      for (const row of g.rows) {
        put(r, 0, row.name, st.get({ b: true, sz: 9, border: 'all', bc: '999999', h: 'left' }));
        put(r, 1, row.designation.length > 40 ? row.designation.slice(0, 38).trim() + '…' : row.designation, st.get({ sz: 7, color: C.muted, border: 'all', bc: '999999', h: 'left' }));
        // which plan covers each day (approved first, then requested, then rejected)
        const order = { approved: 0, requested: 1, rejected: 2 };
        const plans = [...row.plans].sort((a, b) => order[a.status] - order[b.status]);
        days.forEach((d, k) => {
          const p = plans.find((x) => x.from <= d && x.to >= d);
          const dow = new Date(d + 'T00:00:00Z').getUTCDay();
          const first = p && (p.from === d || d === days[0]);
          const fill = p ? ST[p.status].fill : hol.has(d) ? C.hol : dow === 5 ? C.fri : null;
          put(r, D0 + k, first ? p.code : '', st.get({ b: true, sz: 7, fill, color: p ? ST[p.status].text : C.text, h: 'left', border: 'all', bc: p ? ST[p.status].fill : C.grid, leftThick: d.endsWith('-01') || undefined, bcThick: '333333' }));
        });
        heights.set(r, 18); r++;
      }
    }
    if (!model.groups.length) { put(r, 0, 'No staff.', st.get({ i: true, h: 'left' })); r++; }

    const widths = [24, 30, ...days.map(() => 1.6)];
    const logo = logoAtRight(widths, last, 40, 0);
    const sheetData = [...rows.keys()].sort((a, b) => a - b).map((rr) => {
      const cells = [...rows.get(rr).entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x).join('');
      return `<row r="${rr}"${heights.has(rr) ? ` ht="${heights.get(rr)}" customHeight="1"` : ''}>${cells}</row>`;
    }).join('');
    sheets.push({ name: 'Plan chart', logo, xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${colName(last)}${r}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0" zoomScale="90"><pane xSplit="2" ySplit="${H2}" topLeftCell="${colName(D0)}${H2 + 1}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${sheetData}</sheetData>
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
<printOptions/>
${logo ? logo.sheetTag.replace('rId1', 'rIdLogo') : ''}
</worksheet>` });
  }

  // ----- sheet 2: the list of plans
  {
    const head = ['Staff', 'Designation', 'Roster', 'Leave', 'From', 'To', 'Days', 'Status', 'Note', 'Added by', 'Approved / rejected by'];
    const hs = st.get({ b: true, sz: 10, fill: C.head, border: 'all', wrap: true });
    const cell = (r, c, v, s) => (v === '' || v == null ? `<c r="${colName(c)}${r}" s="${s}"/>`
      : typeof v === 'number' ? `<c r="${colName(c)}${r}" s="${s}"><v>${v}</v></c>`
        : `<c r="${colName(c)}${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`);
    const out = [];
    out.push(`<row r="1" ht="20" customHeight="1">${cell(1, 0, model.title, st.get({ b: true, sz: 13, h: 'left' }))}</row>`);
    out.push(`<row r="2">${cell(2, 0, model.period, st.get({ i: true, sz: 9, h: 'left' }))}</row>`);
    out.push(`<row r="4" ht="18" customHeight="1">${head.map((h, c) => cell(4, c, h, hs)).join('')}</row>`);
    model.list.forEach((p, i) => {
      const r = 5 + i;
      const base = { sz: 10, border: 'all', bc: 'BFBFBF', h: 'left' };
      const vals = [p.staff, p.designation, p.roster, p.code + (p.type ? ' — ' + p.type : ''), fmt(p.from), fmt(p.to), p.days, ST[p.status].label, p.note || '', p.by || '', p.decided || ''];
      out.push(`<row r="${r}">${vals.map((v, c) => cell(r, c, v, st.get(c === 7 ? { ...base, b: true, fill: ST[p.status].fill, color: ST[p.status].text, h: 'center' } : c === 6 ? { ...base, h: 'right' } : base))).join('')}</row>`);
    });
    const widths = [24, 22, 26, 22, 13, 13, 7, 12, 30, 18, 22];
    sheets.push({ name: 'Plans', xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${out.join('')}</sheetData>
${model.list.length ? `<autoFilter ref="A4:K${4 + model.list.length}"/>` : ''}
<pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>` });
  }

  // ----- the workbook
  const logo = sheets[0].logo;
  // the logo parts are written for sheet1 with rId1; we renamed it rIdLogo above
  const logoFiles = logo ? logo.files.map((f) => (f.name === 'xl/worksheets/_rels/sheet1.xml.rels' ? { ...f, data: f.data.replace('Id="rId1"', 'Id="rIdLogo"') } : f)) : [];
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${logo ? logo.contentTypes : ''}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, k) => `<sheet name="${xmlEsc(s.name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets>${model.list.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Plans!$A$4:$K$${4 + model.list.length}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">'Plan chart'!$A:$B,'Plan chart'!$5:$6</definedName></definedNames>` : `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'Plan chart'!$A:$B,'Plan chart'!$5:$6</definedName></definedNames>`}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: st.xml() },
    ...sheets.map((s, k) => ({ name: `xl/worksheets/sheet${k + 1}.xml`, data: s.xml })),
    ...logoFiles,
  ];
  const blob = zip(files);
  if (typeof document !== 'undefined') download(blob, filename);
  return blob;
}

// ===================================================================== PDF
export async function downloadPlanPdf(model, filename) {
  await logoReady;
  const logo = getLogo();
  const PW = 842, PH = 595, M = 26, UW = PW - 2 * M;
  const pages = [];
  let ops;
  const Y = (y) => (PH - y).toFixed(2);
  const fill = (hex) => ops.push(`${rgb(hex)} rg`);
  const stroke = (hex) => ops.push(`${rgb(hex)} RG`);
  const rect = (x, y, w, h, mode) => ops.push(`${x.toFixed(2)} ${Y(y + h)} ${w.toFixed(2)} ${h.toFixed(2)} re ${mode}`);
  const line = (x1, y1, x2, y2, w = 0.5) => ops.push(`${w} w ${x1.toFixed(2)} ${Y(y1)} m ${x2.toFixed(2)} ${Y(y2)} l S`);
  const text = (s, x, y, font, size, color = C.text) => { if (s === '' || s == null) return; fill(color); ops.push(`BT /${FONT_REF[font]} ${size} Tf ${x.toFixed(2)} ${Y(y)} Td ${pdfStr(s)} Tj ET`); };
  const center = (s, cx, y, font, size, color) => text(s, cx - textW(s, font, size) / 2, y, font, size, color);
  const fit = (s, font, size, w) => { s = String(s ?? ''); if (textW(s, font, size) <= w) return s; while (s.length > 1 && textW(s + '…', font, size) > w) s = s.slice(0, -1); return s + '…'; };

  const newPage = (cont) => {
    ops = []; pages.push(ops);
    text(model.org[0], M, M + 8, 'HB', 7.5);
    text(model.org[1], M, M + 17, 'HB', 7.5);
    const title = model.title + (cont ? ' (continued)' : '');
    const tw = textW(title, 'TB', 13);
    center(title, PW / 2, M + 15, 'TB', 13);
    stroke(C.text); line(PW / 2 - tw / 2, M + 17, PW / 2 + tw / 2, M + 17, 0.8);
    if (logo) { const ih = 32, iw = ih * logo.w / logo.h; ops.push(`q ${iw.toFixed(2)} 0 0 ${ih} ${(PW - M - iw).toFixed(2)} ${Y(M - 4 + ih)} cm /Im1 Do Q`); }
    text(model.period, M, M + 31, 'HBO', 7.5);
    return M + 40;
  };

  // ----- the chart
  const days = dayList(model.year);
  const N = days.length;
  const nameW = 170, tx = M + nameW, tw = UW - nameW;
  const xOf = (d) => tx + (days.indexOf(d) / N) * tw;
  const monthStarts = days.map((d, k) => [d, k]).filter(([d]) => d.endsWith('-01'));
  const hol = new Set(model.holidays || []);
  const ROW = 17, GROUP = 14, HEAD = 26;
  const drawHead = (y) => {
    fill(C.head); rect(M, y, UW, HEAD, 'f');
    text('Staff', M + 5, y + 16, 'HB', 8.5);
    monthStarts.forEach(([d, k], i) => {
      const x = tx + (k / N) * tw, x2 = i + 1 < monthStarts.length ? tx + (monthStarts[i + 1][1] / N) * tw : tx + tw;
      center(MONTHS[i], (x + x2) / 2, y + 11, 'HB', 8);
    });
    // public holidays as small pink ticks under the month names
    fill('E06666');
    for (const d of hol) if (d.startsWith(String(model.year))) rect(xOf(d), y + HEAD - 8, Math.max(1.2, tw / N), 6, 'f');
    stroke('555555'); ops.push('0.5 w'); rect(M, y, UW, HEAD, 'S');
    return y + HEAD;
  };
  const gridLines = (y0, y1) => {
    stroke('BFBFBF');
    for (const [, k] of monthStarts) line(tx + (k / N) * tw, y0, tx + (k / N) * tw, y1, 0.4);
    stroke('555555'); line(tx, y0, tx, y1, 0.6);
  };
  const legend = (y) => {
    let x = M;
    for (const k of ['approved', 'requested']) { fill(ST[k].fill); rect(x, y - 7, 16, 8, 'f'); text(ST[k].label, x + 20, y, 'H', 8); x += 80; }
    fill('E06666'); rect(x, y - 7, 3, 8, 'f'); text('Public holiday', x + 7, y, 'H', 8); x += 82;
    if (model.today?.startsWith(String(model.year))) { fill('DC2626'); rect(x + 6, y - 8, 1.4, 10, 'f'); text('Today', x + 12, y, 'H', 8); }
  };

  let y = newPage(false);
  legend(y + 4); y += 12;
  let top = y; y = drawHead(y);
  const bottomLimit = PH - M - 14;
  const todayX = model.today?.startsWith(String(model.year)) ? xOf(model.today) : null;
  const closeChart = (yEnd) => {
    gridLines(top + HEAD, yEnd);
    if (todayX !== null) { stroke('DC2626'); line(todayX, top + HEAD, todayX, yEnd, 1); }
    stroke('333333'); ops.push('1 w'); rect(M, top, UW, yEnd - top, 'S');
  };
  const rowsFlat = [];
  for (const g of model.groups) { rowsFlat.push({ group: g.name }); for (const r of g.rows) rowsFlat.push(r); }
  for (const item of rowsFlat) {
    const h = item.group ? GROUP : ROW;
    if (y + h > bottomLimit) { closeChart(y); y = newPage(true); top = y; y = drawHead(y); }
    if (item.group) {
      fill(C.group); rect(M, y, UW, h, 'f');
      text(item.group, M + 5, y + 10, 'HB', 8, '2E6B2E');
    } else {
      text(fit(item.name, 'HB', 7.5, nameW - 10), M + 5, y + 8, 'HB', 7.5);
      text(fit(item.designation, 'H', 6, nameW - 10), M + 5, y + 14.5, 'H', 6, C.muted);
      const order = { rejected: 0, requested: 1, approved: 2 };
      for (const p of [...item.plans].sort((a, b) => order[a.status] - order[b.status])) {
        const a = p.from < days[0] ? days[0] : p.from, b = p.to > days[N - 1] ? days[N - 1] : p.to;
        const x = xOf(a), w = Math.max(2, ((days.indexOf(b) - days.indexOf(a) + 1) / N) * tw);
        fill(ST[p.status].fill); rect(x, y + 3, w, h - 6, 'f');
        if (p.status === 'requested') { stroke('BF9000'); ops.push('0.6 w [2 1.5] 0 d'); rect(x, y + 3, w, h - 6, 'S'); ops.push('[] 0 d'); }
        if (w > textW(p.code, 'HB', 6.5) + 3) center(p.code, x + w / 2, y + h / 2 + 2.3, 'HB', 6.5, ST[p.status].text);
      }
    }
    stroke('D0D0D0'); line(M, y + h, M + UW, y + h, 0.4);
    y += h;
  }
  if (!rowsFlat.length) { text('No staff.', M + 5, y + 12, 'H', 8); y += ROW; }
  closeChart(y);

  // ----- the list of plans
  if (model.list.length) {
    const cols = [['Staff', 150], ['Roster', 120], ['Leave', 90], ['From – to', 140], ['Days', 36], ['Status', 70], ['Note', UW - 606]];
    const listHead = (yy) => {
      fill(C.head); rect(M, yy, UW, 16, 'f');
      let x = M; for (const [h, w] of cols) { text(h, x + 4, yy + 11, 'HB', 8); x += w; }
      stroke('555555'); ops.push('0.5 w'); rect(M, yy, UW, 16, 'S');
      return yy + 16;
    };
    y += 22;
    if (y + 60 > bottomLimit) y = newPage(true);
    text('Plans', M, y, 'HB', 10); y += 6;
    y = listHead(y);
    for (const p of model.list) {
      if (y + 15 > bottomLimit) { y = newPage(true); y = listHead(y); }
      const vals = [p.staff, p.roster, p.code + (p.type ? ' ' + p.type : ''), `${fmt(p.from)} – ${fmt(p.to)}`, String(p.days), ST[p.status].label, p.note || ''];
      let x = M;
      vals.forEach((v, i) => {
        const w = cols[i][1];
        if (i === 5) { fill(ST[p.status].fill); rect(x + 2, y + 3, w - 4, 10, 'f'); center(v, x + w / 2, y + 10.5, 'HB', 7, ST[p.status].text); }
        else if (i === 4) text(v, x + w - 6 - textW(v, 'H', 8), y + 10.5, 'H', 8);
        else text(fit(v, i === 0 ? 'HB' : 'H', 8, w - 8), x + 4, y + 10.5, i === 0 ? 'HB' : 'H', 8);
        x += w;
      });
      stroke('D0D0D0'); line(M, y + 15, M + UW, y + 15, 0.4);
      y += 15;
    }
  }
  // page numbers
  pages.forEach((p, i) => { ops = p; const s = `Page ${i + 1} of ${pages.length}`; text(s, PW - M - textW(s, 'H', 7), PH - M + 8, 'H', 7, C.muted); });

  // ----- assemble the PDF file: catalog, pages, [page, content] per page, 4 fonts, logo, info
  const n = pages.length;
  const fontBase = 3 + 2 * n;
  const imgId = fontBase + 4;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`];
  pages.forEach((p, i) => {
    const content = p.join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 ${fontBase} 0 R /F2 ${fontBase + 1} 0 R /F3 ${fontBase + 2} 0 R /F4 ${fontBase + 3} 0 R >>${logo ? ` /XObject << /Im1 ${imgId} 0 R >>` : ''} >> /Contents ${4 + 2 * i} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objs.push(...['H', 'HB', 'TB', 'HBO'].map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${FONT_NAME[f]} /Encoding /WinAnsiEncoding >>`));
  if (logo) objs.push(`<< /Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.bytes.length} >>\nstream\n${bin(logo.bytes)}\nendstream`);
  objs.push(`<< /Title ${pdfStr(model.title)} /Producer (IHC Inventory) >>`);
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
