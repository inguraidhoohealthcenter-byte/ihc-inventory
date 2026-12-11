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

// The greeting card (1080 × 1350, good for WhatsApp and Viber)
export async function annivCard({ name, designation, joined, years, photo, message }) {
  const W = 1080, H = 1350;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  try { await document.fonts?.load?.('700 40px Inter'); } catch { /* system font */ }
  const F = (w, px, fam = 'Inter, "Segoe UI", Arial, sans-serif') => `${w} ${px}px ${fam}`;
  // background
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#04403B'); bg.addColorStop(0.55, '#0B6E64'); bg.addColorStop(1, '#14B8A6');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  // soft light behind the photo
  const glow = g.createRadialGradient(W / 2, 560, 40, W / 2, 560, 520);
  glow.addColorStop(0, 'rgba(255,255,255,.22)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow; g.fillRect(0, 0, W, H);
  // confetti (the same pattern every time)
  let r = 7; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  const colors = ['#FCD34D', '#FDE68A', '#F9A8D4', '#A7F3D0', '#FFFFFF', '#FDBA74'];
  for (let i = 0; i < 140; i++) {
    const x = rnd() * W, y = rnd() * H, s = 6 + rnd() * 12;
    // only around the edges and corners, never over the words or the photo
    if (x > 110 && x < W - 110 && y > 60 && y < H - 50) continue;
    g.save(); g.translate(x, y); g.rotate(rnd() * Math.PI); g.globalAlpha = 0.35 + rnd() * 0.5;
    g.fillStyle = colors[i % colors.length];
    if (i % 3 === 0) { g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 2); g.fill(); } else g.fillRect(-s / 2, -s / 5, s, s / 2.5);
    g.restore();
  }
  // inner frame
  g.strokeStyle = 'rgba(253,230,138,.55)'; g.lineWidth = 3; g.strokeRect(36, 36, W - 72, H - 72);
  // logo and health centre
  const logo = await loadImg('/img/ihc-logo.png');
  if (logo) { const lh = 96, lw = (logo.width / logo.height) * lh; g.drawImage(logo, W / 2 - lw / 2, 70, lw, lh); }
  g.textAlign = 'center'; g.fillStyle = 'rgba(255,255,255,.85)'; g.font = F(600, 26);
  g.fillText('INGURAIDHOO HEALTH CENTER', W / 2, 205);
  // heading
  g.fillStyle = '#FDE68A'; g.font = F('italic 700', 74, 'Georgia, "Times New Roman", serif');
  g.fillText('Happy Work Anniversary', W / 2, 300);
  // photo with a gold ring
  const cx = W / 2, cy = 560, R = 200;
  const ring = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  ring.addColorStop(0, '#FDE68A'); ring.addColorStop(0.5, '#F59E0B'); ring.addColorStop(1, '#FDE68A');
  g.beginPath(); g.arc(cx, cy, R + 14, 0, Math.PI * 2); g.fillStyle = ring; g.fill();
  g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
  const img = await loadImg(photo);
  if (img) { const s = Math.min(img.width, img.height); g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, cx - R, cy - R, R * 2, R * 2); }
  else { g.fillStyle = '#E6F4F1'; g.fillRect(cx - R, cy - R, R * 2, R * 2); g.fillStyle = '#0B6E64'; g.font = F(700, 150); g.textBaseline = 'middle'; g.fillText(initials(name), cx, cy + 6); g.textBaseline = 'alphabetic'; }
  g.restore();
  // years badge
  const bx = cx + 150, by = cy + 150;
  g.beginPath(); g.arc(bx, by, 82, 0, Math.PI * 2); g.fillStyle = '#FFFFFF'; g.fill();
  g.lineWidth = 8; g.strokeStyle = '#F59E0B'; g.stroke();
  g.fillStyle = '#04403B'; g.font = F(800, years >= 10 ? 62 : 72); g.fillText(String(years), bx, by + 14);
  g.font = F(700, 20); g.fillText(years === 1 ? 'YEAR' : 'YEARS', bx, by + 44);
  // name and role
  g.fillStyle = '#FFFFFF'; g.font = F(800, name.length > 24 ? 56 : 66);
  g.fillText(name, W / 2, 875);
  g.fillStyle = 'rgba(255,255,255,.82)';
  let rs = 32; g.font = F(500, rs);
  let role = wrap(g, designation, 880);
  while (role.length > 2 && rs > 22) { rs -= 2; g.font = F(500, rs); role = wrap(g, designation, 880); }
  role.slice(0, 2).forEach((ln, i) => g.fillText(ln, W / 2, 925 + i * (rs + 8)));
  let y = 925 + (Math.min(role.length, 2) - 1) * (rs + 8);
  // celebration line
  g.fillStyle = '#FDE68A'; g.font = F(700, 34);
  g.fillText(`Celebrating ${years} ${years === 1 ? 'year' : 'years'} of dedicated service`, W / 2, y + 70);
  // message
  g.fillStyle = '#FFFFFF'; g.font = F('italic 400', 34, 'Georgia, "Times New Roman", serif');
  const lines = wrap(g, `“${message}”`, 860).slice(0, 4);
  lines.forEach((ln, i) => g.fillText(ln, W / 2, y + 138 + i * 48));
  // footer
  const since = new Date(utc(joined)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  g.fillStyle = 'rgba(255,255,255,.75)'; g.font = F(500, 24);
  g.fillText(`With us since ${since} · With gratitude, your IHC family`, W / 2, 1290);
  return cv;
}

// A chosen photo, cropped square and made small (400 × 400 JPEG)
export async function photoFromFile(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Please choose a photo');
  const url = URL.createObjectURL(file);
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
  } finally { URL.revokeObjectURL(url); }
}
