// Shared logic for the "next school year" counter (ProgressThermometer) and the donation flow (GiveFlow):
// reading the published sheet, the arithmetic, the donor's own not-yet-booked gift, and painting the bar.
//
// The donor's own gift lives ONLY in their browser (localStorage). It is self-declared — nothing here
// knows that money arrived — so it never changes what other visitors see, and it is dropped again as soon
// as the sheet's "Stand" date is later than the day of the gift (the official figure then includes it).

export type Funding = { raised: number; students: number; asof: string };
export type Gift = { amount: number; ts: number };
export type Paint = {
  gift?: number;      // own gift included in the bar (EUR)
  preview?: number;   // amount shown as a pale "what if" segment (EUR)
  from?: number;      // animate from this total (EUR) to the new one
};

// ---- sheet ---------------------------------------------------------------------------------
// Split one CSV line, respecting double-quoted fields (values may contain commas).
const splitCsv = (line: string): string[] => {
  const out: string[] = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
};
// German-formatted number -> Number:  "35.401,26" -> 35401.26 ,  "30.000" -> 30000
const num = (s: string): number => {
  if (s == null) return NaN;
  let t = String(s).replace(/[^\d.,-]/g, '');
  if (t.indexOf(',') > -1) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/\.(?=\d{3}(?:\D|$))/g, '');
  return parseFloat(t);
};

const cache = new Map<string, Promise<Funding | null>>();
/** Live figures from the published sheet (one fetch per page, shared by every caller). null on any problem. */
export function loadFunding(url: string, year: string): Promise<Funding | null> {
  if (!url) return Promise.resolve(null);
  const key = url + '|' + year;
  if (!cache.has(key)) cache.set(key, (async () => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return null;
      const rows = (await res.text()).trim().split(/\r?\n/).map(splitCsv);
      // Prefer the row whose year matches; else the first row with a numeric amount.
      let row = year ? rows.find((c) => c[2] === year && isFinite(num(c[0]))) : undefined;
      if (!row) row = rows.find((c) => c[0] !== '' && !/[a-zA-Z]/.test(c[0]) && isFinite(num(c[0])));
      if (!row) return null;
      const raised = num(row[0]);
      if (!isFinite(raised) || raised < 0) return null;
      const kids = Math.round(num(row[4])); // column 5 ("Stipendien") = children currently supported
      return { raised, students: isFinite(kids) && kids > 0 ? kids : 0, asof: row[3] || '' };
    } catch { return null; }
  })());
  return cache.get(key)!;
}

// ---- arithmetic ----------------------------------------------------------------------------
/** Progress inside the school year currently being filled. */
export function calc(total: number, unit: number) {
  const into = Math.floor((((total % unit) + unit) % unit) + 1e-6);
  return { into, left: unit - into, pct: Math.round((into / unit) * 100) };
}

// ---- the donor's own gift ------------------------------------------------------------------
const KEY = 'ff-gift';
const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
export function readGift(): Gift | null {
  try {
    const g = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!g || !(Number(g.amount) > 0) || !(Number(g.ts) > 0) || Date.now() - Number(g.ts) > MAX_AGE_MS) return null;
    return { amount: Number(g.amount), ts: Number(g.ts) };
  } catch { return null; }
}
/** Adds to a gift already noted (someone who gives twice sees both). */
export function addGift(amount: number, asof: string): Gift {
  const prev = readGift();
  const g = { amount: (giftCounts(prev, asof) ? prev!.amount : 0) + amount, ts: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* private mode: the gift shows until the page is left */ }
  return g;
}
export function clearGift() { try { localStorage.removeItem(KEY); } catch { /* nothing stored */ } }
/** True while the official figure cannot include the gift yet: the sheet's "Stand" is not later than the day of the gift. */
export function giftCounts(g: Gift | null, asof: string): boolean {
  if (!g) return false;
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec((asof || '').trim());
  if (!m) return true;
  const stand = new Date(+m[3], +m[2] - 1, +m[1]).getTime();
  const d = new Date(g.ts); const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return stand <= day;
}

// ---- painting ------------------------------------------------------------------------------
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const q = (el: HTMLElement, sel: string) => el.querySelector(sel) as HTMLElement | null;
export const euro = (n: number, en: boolean) => {
  const s = new Intl.NumberFormat(en ? 'en-GB' : 'de-DE', { maximumFractionDigits: 0 }).format(n);
  return en ? '€' + s : s + ' €';
};

/** Paints one counter element. Safe to call again and again; `from` plays the "your gift counts" movement. */
export function paintThermo(el: HTMLElement, f: Funding, o: Paint = {}) {
  const en = el.getAttribute('data-lang') === 'en';
  const unit = parseFloat(el.getAttribute('data-unit') || '800') || 800;
  const gift = o.gift && o.gift > 0 ? o.gift : 0;
  const total = f.raised + gift;
  const now = calc(total, unit);
  const leftEl = q(el, '[data-thermo-left]'), fill = q(el, '[data-thermo-fill]'), pctEl = q(el, '[data-thermo-pct]');
  const track = q(el, '[data-thermo-track]'), prev = q(el, '[data-thermo-preview]');
  const leftText = (n: number) => (en ? euro(n, true) + ' to go' : 'Noch ' + euro(n, false));
  const pctText = (p: number) => (en ? p + '%' : p + ' %');
  const setBar = (p: number) => { if (fill) fill.style.width = p + '%'; if (pctEl) pctEl.textContent = pctText(p); };
  const setLeft = (n: number) => { if (leftEl) leftEl.textContent = leftText(n); };

  // children supported, "as of", own-gift note
  const kidsEl = q(el, '[data-thermo-students]'); if (kidsEl && f.students > 0) kidsEl.textContent = String(f.students);
  const asofEl = q(el, '[data-thermo-asof]'); if (asofEl && f.asof) asofEl.textContent = (en ? 'As of' : 'Stand') + ': ' + f.asof + ' · ';
  const own = q(el, '[data-thermo-own]');
  if (own) {
    own.hidden = !gift;
    if (gift) own.textContent = en
      ? `Including your gift of ${euro(gift, true)}. The official counter is updated once the board has reviewed and booked your donation.`
      : `Einschließlich Ihrer Spende von ${euro(gift, false)}. Der offizielle Zähler wird aktualisiert, sobald der Vorstand Ihre Spende geprüft und verbucht hat.`;
  }
  if (track) {
    track.setAttribute('aria-valuenow', String(now.into));
    track.setAttribute('aria-label', en
      ? `The next school year: ${euro(now.into, true)} of ${euro(unit, true)}`
      : `Das nächste Schuljahr: ${euro(now.into, false)} von ${euro(unit, false)}`);
  }

  // pale "what if" segment for an amount that is only chosen, not given
  if (prev) {
    const p = o.preview && o.preview > 0 ? Math.min(100 - now.pct, (o.preview / unit) * 100) : 0;
    prev.hidden = !(p > 0);
    prev.style.left = `max(${now.pct}%, 3.5rem)`;
    prev.style.width = p + '%';
  }

  const token = String(Date.now() + Math.random()); el.dataset.paint = token; // a newer paint cancels a running one
  if (o.from == null || o.from === total || reduced()) { setBar(now.pct); setLeft(now.left); return; }

  // movement: the number counts down while the bar grows; a completed year fills up first, then starts anew
  const was = calc(o.from, unit);
  const completes = total - o.from >= was.left;
  const count = (a: number, b: number, ms: number, done?: () => void) => {
    const t0 = performance.now();
    const step = (t: number) => {
      if (el.dataset.paint !== token) return;
      const k = Math.min(1, (t - t0) / ms); const e = 1 - Math.pow(1 - k, 3);
      setLeft(Math.round(a + (b - a) * e));
      if (k < 1) requestAnimationFrame(step); else if (done) done();
    };
    requestAnimationFrame(step);
  };
  setBar(was.pct); setLeft(was.left);
  // whatever happens to the animation frames (a throttled or background tab): end on the true figures
  setTimeout(() => { if (el.dataset.paint === token) { setBar(now.pct); setLeft(now.left); } }, completes ? 2600 : 1400);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (el.dataset.paint !== token) return;
    if (!completes) { setBar(now.pct); count(was.left, now.left, 900); return; }
    setBar(100);
    count(was.left, 0, 900, () => setTimeout(() => {
      if (el.dataset.paint !== token) return;
      setBar(now.pct); setLeft(now.left);
    }, 900));
  }));
}

/** Build-time figures of a counter element (the fallback when the sheet cannot be read). */
export function builtFunding(el: HTMLElement): Funding {
  return {
    raised: parseFloat(el.getAttribute('data-raised') || '0') || 0,
    students: parseInt(el.getAttribute('data-students') || '0', 10) || 0,
    asof: el.getAttribute('data-asof') || '',
  };
}
