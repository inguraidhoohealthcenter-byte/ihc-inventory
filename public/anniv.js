// Work anniversaries: dates, greetings and the shareable greeting card. Loaded only on the Work anniversaries page.

const DAY = 86400000;
const utc = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const iso = (t) => new Date(t).toISOString().slice(0, 10);
// The anniversary in a given year (29 February falls on 28 February in other years)
const annivIn = (joined, year) => {
  const [, m, d] = joined.split('-').map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return Date.UTC(year, m - 1, m === 2 && d === 29 && !leap ? 28 : d);
};

// Years and months of service on a date, the next anniversary and how far away it is
export function serviceInfo(joined, todayIso) {
  const today = utc(todayIso), jy = +joined.slice(0, 4), ty = +todayIso.slice(0, 4);
  let next = annivIn(joined, ty);
  if (next < today) next = annivIn(joined, ty + 1);
  const nextYears = new Date(next).getUTCFullYear() - jy;
  let years = ty - jy; if (annivIn(joined, ty) > today) years--;
  const last = annivIn(joined, jy + Math.max(0, years));
  let months = 0; for (let m = 1; m < 12; m++) { const t = new Date(last); t.setUTCMonth(t.getUTCMonth() + m); if (t.getTime() <= today) months = m; }
  return {
    started: utc(joined) <= today,
    years: Math.max(0, years), months,
    next: iso(next), nextYears, daysTo: Math.round((next - today) / DAY),
    isToday: next === today && nextYears > 0,
  };
}

export const serviceText = (s) => (!s.started ? 'Not started yet'
  : `${s.years} year${s.years === 1 ? '' : 's'}${s.months ? `, ${s.months} month${s.months === 1 ? '' : 's'}` : ''}`);

export const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

// Greetings: a few for each stage, chosen the same way each time for the same person and year
const WORDS = {
  1: [
    'One year of caring hands and a kind heart. Thank you for everything you have given to our patients and our team in your very first year.',
    'Your first year with us has gone by, and it has been a gift to work beside you. Here is to many more years of making a difference together.',
    'A year ago you joined our family. Every shift since then, you have brought care, patience and a smile. Thank you.',
  ],
  few: [
    '{n} years of dedication, compassion and teamwork. Your hard work touches the lives of everyone who walks through our doors.',
    'For {n} years you have shown up for our patients and for each other. Thank you for your care, your patience and your kindness.',
    '{n} years of making Inguraidhoo healthier, one patient at a time. We are proud and grateful to have you on our team.',
  ],
  5: [
    'Five years of service, five years of kindness. You have become a pillar of our health centre, and we are truly grateful.',
    'Half a decade of care and commitment! Thank you for the five years you have given to our patients and our community.',
  ],
  mid: [
    '{n} years of steady hands and a generous heart. Your experience guides our team and comforts our patients every day.',
    'For {n} years you have been part of the heartbeat of our health centre. Thank you for your loyalty and your care.',
  ],
  10: [
    'A whole decade of devotion! For ten years you have cared for our island with skill and kindness. Thank you from all of us.',
    'Ten years of service is a rare and beautiful thing. Your dedication has touched more lives than we can count.',
  ],
  long: [
    '{n} years of service — a lifetime of care for our community. Your dedication is an inspiration to every one of us.',
    'For {n} years you have given your time, your skill and your heart. Inguraidhoo is healthier and kinder because of you.',
  ],
};
export function greeting(years, seed = 0) {
  const list = years === 1 ? WORDS[1] : years === 5 ? WORDS[5] : years === 10 ? WORDS[10]
    : years < 5 ? WORDS.few : years < 10 ? WORDS.mid : WORDS.long;
  return list[(seed + years) % list.length].replaceAll('{n}', String(years));
}

const initials = (name) => name.replace(/^(dr\.?|mr\.?|ms\.?|mrs\.?)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const loadImg = (src) => new Promise((res) => { if (!src) return res(null); const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });

function wrap(g, text, maxW) {
  const words = text.split(/\s+/), lines = []; let cur = '';
  for (const w of words) { const t = cur ? cur + ' ' + w : w; if (g.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
  if (cur) lines.push(cur);
  return lines;
}

// Card colours and sizes the person can choose from
export const CARD_THEMES = {
  teal: { label: 'Teal', bg: ['#04403B', '#0B6E64', '#14B8A6'], accent: '#FDE68A', ring: ['#FDE68A', '#F59E0B'], swatch: '#0B6E64' },
  ocean: { label: 'Ocean blue', bg: ['#0B2447', '#19376D', '#2E86C1'], accent: '#FDE68A', ring: ['#FDE68A', '#F59E0B'], swatch: '#19376D' },
  royal: { label: 'Royal purple', bg: ['#2E1065', '#5B21B6', '#8B5CF6'], accent: '#FDE68A', ring: ['#FDE68A', '#F59E0B'], swatch: '#5B21B6' },
  rose: { label: 'Rose', bg: ['#6B0F2B', '#9F1239', '#E11D48'], accent: '#FFE4E6', ring: ['#FFE4E6', '#FDA4AF'], swatch: '#9F1239' },
  night: { label: 'Midnight gold', bg: ['#0B0B12', '#1C1C2B', '#2D2D44'], accent: '#F5C451', ring: ['#FCE7A2', '#D4A017'], swatch: '#1C1C2B' },
  sunrise: { label: 'Sunrise', bg: ['#7C2D12', '#C2410C', '#F59E0B'], accent: '#FFFBEB', ring: ['#FFFBEB', '#FDE68A'], swatch: '#C2410C' },
};
export const CARD_SIZES = {
  portrait: { label: 'Portrait (4:5)', h: 1350 },
  square: { label: 'Square', h: 1080 },
  story: { label: 'Status / story (9:16)', h: 1920 },
};

// The greeting card (1080 wide; 4:5, square or 9:16). Every text can be changed.
export async function annivCard({ name, designation, joined, years, photo, message, heading = 'Happy Work Anniversary',
  footer = '', theme = 'teal', size = 'portrait', confetti = true, showPhoto = true, showYears = true }) {
  const T = CARD_THEMES[theme] || CARD_THEMES.teal;
  const W = 1080, H = (CARD_SIZES[size] || CARD_SIZES.portrait).h;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  try { await document.fonts?.load?.('700 40px Inter'); } catch { /* system font */ }
  const F = (w, px, fam = 'Inter, "Segoe UI", Arial, sans-serif') => `${w} ${px}px ${fam}`;
  const SERIF = 'Georgia, "Times New Roman", serif';
  // background
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, T.bg[0]); bg.addColorStop(0.55, T.bg[1]); bg.addColorStop(1, T.bg[2]);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  // confetti around the edges (the same pattern every time)
  if (confetti) {
    let r = 7; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
    const colors = ['#FCD34D', '#FDE68A', '#F9A8D4', '#A7F3D0', '#FFFFFF', '#FDBA74'];
    for (let i = 0; i < 160; i++) {
      const x = rnd() * W, y = rnd() * H, s = 6 + rnd() * 12;
      if (x > 110 && x < W - 110 && y > 60 && y < H - 50) continue;
      g.save(); g.translate(x, y); g.rotate(rnd() * Math.PI); g.globalAlpha = 0.35 + rnd() * 0.5;
      g.fillStyle = colors[i % colors.length];
      if (i % 3 === 0) { g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 2); g.fill(); } else g.fillRect(-s / 2, -s / 5, s, s / 2.5);
      g.restore();
    }
  }
  g.strokeStyle = T.accent; g.globalAlpha = 0.55; g.lineWidth = 3; g.strokeRect(36, 36, W - 72, H - 72); g.globalAlpha = 1;
  g.textAlign = 'center';
  const logo = await loadImg('/img/ihc-logo.png');
  const img = showPhoto ? await loadImg(photo) : null;

  // ---- lay out the parts top to bottom, then spread the free space between them ----
  const R = size === 'square' ? 150 : size === 'story' ? 230 : 195;
  const fit = (text, weight, px, fam, maxW, min) => { let p = px; g.font = F(weight, p, fam); while (g.measureText(text).width > maxW && p > min) { p -= 2; g.font = F(weight, p, fam); } return p; };
  const hPx = fit(heading, 'italic 700', size === 'square' ? 66 : 74, SERIF, 940, 36);
  const nPx = fit(name, 800, size === 'square' ? 58 : 66, undefined, 940, 34);
  let rs = 32; g.font = F(500, rs); let role = wrap(g, designation || '', 880);
  while (role.length > 2 && rs > 22) { rs -= 2; g.font = F(500, rs); role = wrap(g, designation || '', 880); }
  role = role.slice(0, 2);
  const celebrate = `Celebrating ${years} ${years === 1 ? 'year' : 'years'} of dedicated service`;
  let mPx = size === 'story' ? 38 : 34; g.font = F('italic 400', mPx, SERIF);
  let msg = message ? wrap(g, `“${message}”`, 860) : [];
  const maxLines = size === 'square' ? 3 : size === 'story' ? 7 : 4;
  while (msg.length > maxLines && mPx > 24) { mPx -= 2; g.font = F('italic 400', mPx, SERIF); msg = wrap(g, `“${message}”`, 860); }
  const blocks = [
    logo && { h: 96, draw: (y) => { const lw = (logo.width / logo.height) * 96; g.drawImage(logo, W / 2 - lw / 2, y, lw, 96); } },
    { h: 30, draw: (y) => { g.fillStyle = 'rgba(255,255,255,.85)'; g.font = F(600, 26); g.fillText('INGURAIDHOO HEALTH CENTER', W / 2, y + 26); } },
    heading && { h: hPx * 1.1, draw: (y) => { g.fillStyle = T.accent; g.font = F('italic 700', hPx, SERIF); g.fillText(heading, W / 2, y + hPx * 0.85); } },
    (showPhoto || showYears) && { h: showPhoto ? Math.max(2 * R + 28, (showYears ? 1.75 * R + 110 : 0)) : 170, draw: (y) => {
      const cx = W / 2;
      if (showPhoto) {
        const cy = y + R + 14;
        const ring = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
        ring.addColorStop(0, T.ring[0]); ring.addColorStop(0.5, T.ring[1]); ring.addColorStop(1, T.ring[0]);
        g.beginPath(); g.arc(cx, cy, R + 14, 0, Math.PI * 2); g.fillStyle = ring; g.fill();
        g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
        if (img) { const s = Math.min(img.width, img.height); g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, cx - R, cy - R, R * 2, R * 2); }
        else { g.fillStyle = '#E6F4F1'; g.fillRect(cx - R, cy - R, R * 2, R * 2); g.fillStyle = T.bg[1]; g.font = F(700, R * 0.75); g.textBaseline = 'middle'; g.fillText(initials(name), cx, cy + 6); g.textBaseline = 'alphabetic'; }
        g.restore();
        if (showYears) badge(cx + R * 0.75, cy + R * 0.75, 82);
      } else if (showYears) badge(cx, y + 85, 85);
    } },
    { h: nPx * 1.05, draw: (y) => { g.fillStyle = '#FFFFFF'; g.font = F(800, nPx); g.fillText(name, W / 2, y + nPx * 0.85); } },
    role.length && { h: role.length * (rs + 8), draw: (y) => { g.fillStyle = 'rgba(255,255,255,.82)'; g.font = F(500, rs); role.forEach((ln, i) => g.fillText(ln, W / 2, y + rs + i * (rs + 8))); } },
    showYears && { h: 40, draw: (y) => { g.fillStyle = T.accent; g.font = F(700, 34); g.fillText(celebrate, W / 2, y + 34); } },
    msg.length && { h: msg.length * mPx * 1.42, draw: (y) => { g.fillStyle = '#FFFFFF'; g.font = F('italic 400', mPx, SERIF); msg.forEach((ln, i) => g.fillText(ln, W / 2, y + mPx + i * mPx * 1.42)); } },
  ].filter(Boolean);
  function badge(bx, by, br) {
    g.beginPath(); g.arc(bx, by, br, 0, Math.PI * 2); g.fillStyle = '#FFFFFF'; g.fill();
    g.lineWidth = 8; g.strokeStyle = T.ring[1]; g.stroke();
    g.fillStyle = T.bg[0]; g.font = F(800, years >= 10 ? 62 : 72); g.fillText(String(years), bx, by + 14);
    g.font = F(700, 20); g.fillText(years === 1 ? 'YEAR' : 'YEARS', bx, by + 44);
  }
  const top = 66, bottom = H - 96;
  const used = blocks.reduce((a, b) => a + b.h, 0);
  const gap = Math.max(12, Math.min(size === 'story' ? 90 : 46, (bottom - top - used) / Math.max(1, blocks.length - 1)));
  let y = top + Math.max(0, (bottom - top - used - gap * (blocks.length - 1)) / 2);
  for (const b of blocks) { b.draw(y); y += b.h + gap; }
  // footer
  const since = new Date(utc(joined)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const foot = footer.trim() ? footer.trim() : `With us since ${since} · With gratitude, your IHC family`;
  g.fillStyle = 'rgba(255,255,255,.78)'; fit(foot, 500, 24, undefined, 960, 16);
  g.fillText(foot, W / 2, H - 60);
  return cv;
}
export const defaultFooter = (joined) => `With us since ${new Date(utc(joined)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })} · With gratitude, your IHC family`;
export const greetingsFor = (years) => (years === 1 ? WORDS[1] : years === 5 ? WORDS[5] : years === 10 ? WORDS[10]
  : years < 5 ? WORDS.few : years < 10 ? WORDS.mid : WORDS.long).map((t) => t.replaceAll('{n}', String(years)));

// A chosen photo, cropped square and made small (400 × 400 JPEG)
export async function photoFromFile(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Please choose a photo');
  // read it as a data: address (the site's security rules do not allow blob: pictures)
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('This photo could not be read.')); r.readAsDataURL(file); });
  try {
    const img = await loadImg(url);
    if (!img) throw new Error('This photo could not be opened. Please try a JPEG or PNG photo.');
    const s = Math.min(img.width, img.height), out = 400;
    const cv = document.createElement('canvas'); cv.width = out; cv.height = out;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, out, out);
    // keep the top of portrait photos (faces are usually in the upper part)
    const sy = img.height > img.width ? Math.min((img.height - s) * 0.25, img.height - s) : (img.height - s) / 2;
    g.drawImage(img, (img.width - s) / 2, sy, s, s, 0, 0, out, out);
    return cv.toDataURL('image/jpeg', 0.85);
  } finally { /* nothing to free for a data: address */ }
}
