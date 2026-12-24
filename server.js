require('dotenv').config();
const express = require('express');
const path = require('path');
const sq = require('./lib/square');
const mail = require('./lib/mail');
const bookings = require('./lib/bookings');
const config = require('./config.json');

const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e.square || e.message);
  res.status(e.status && e.status < 500 ? e.status : 500).json({ error: e.status && e.status < 500 ? e.message : 'Something went wrong. Please try again.' });
});
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s || '');
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isTime = s => /^\d{2}:\d{2}$/.test(s || '');
const money = c => '$' + (c / 100).toFixed(2);
function buyer(b) {
  if (!b || !b.name || !isEmail(b.email)) throw bad('Please enter your name and a valid email.');
  return { name: String(b.name).slice(0, 80), email: b.email.trim().toLowerCase(), phone: b.phone ? String(b.phone).slice(0, 20) : undefined };
}
const notifyOwner = (subject, text) => mail.send({ to: process.env.OWNER_EMAIL, subject, text }).catch(e => console.warn('owner mail failed', e.message));

const shipCfg = { pickupEnabled: true, processingTime: 'Orders ship within 2–3 business days.', pickupInstructions: 'Pick up at the studio during open hours. We\'ll email you when your order is ready.', ...(config.shipping || {}) };
const US_STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
// Validates the delivery choice from the browser; returns a clean object or null (null = no physical items).
function cleanFulfillment(f) {
  if (!f || !['shipment', 'pickup'].includes(f.type)) throw bad('Please choose shipping or pickup.');
  if (f.type === 'pickup') { if (!shipCfg.pickupEnabled) throw bad('Pickup isn\'t available.'); return { type: 'pickup' }; }
  const a = f.address || {}, t = (v, n) => String(v || '').trim().slice(0, n);
  const addr = { line1: t(a.line1, 100), line2: t(a.line2, 100), city: t(a.city, 60), state: t(a.state, 2).toUpperCase(), zip: t(a.zip, 10) };
  if (!addr.line1 || !addr.city || !US_STATES.includes(addr.state) || !/^\d{5}(-\d{4})?$/.test(addr.zip)) throw bad('Please enter a complete US shipping address.');
  return { type: 'shipment', address: addr };
}

// ---- Config for the browser ----
app.get('/api/config', (req, res) => res.json({
  demo: sq.DEMO, env: sq.ENV, currency: sq.CURRENCY,
  appId: process.env.SQUARE_APP_ID || '', locationId: process.env.SQUARE_LOCATION_ID || '',
  studio: config.studio, reservations: { ...config.reservations, hours: undefined },
  parties: config.parties,
  shipping: shipCfg,
  activities: config.activities || [],
  gallery: config.gallery || null,
}));

// ---- Catalog (workshops = category containing "workshop", everything else = shop) ----
app.get('/api/catalog', wrap(async (req, res) => {
  const items = await sq.getCatalog();
  const isW = i => /workshop/i.test(i.category);
  res.json({ workshops: items.filter(isW), products: items.filter(i => !isW(i)) });
}));

// ---- Checkout (workshop tickets + products share one Square order) ----
app.post('/api/checkout', wrap(async (req, res) => {
  const { lines, sourceId } = req.body;
  if (!Array.isArray(lines) || !lines.length) throw bad('Your cart is empty.');
  if (!sourceId) throw bad('Missing payment details.');
  const b = buyer(req.body.buyer);
  // Shop items need a delivery choice; workshop tickets alone don't. Square re-checks which lines are physical.
  const result = await sq.checkoutCart({ lines, buyer: b, sourceId, fulfillment: req.body.fulfillment ? cleanFulfillment(req.body.fulfillment) : null });
  const f = result.fulfillment;
  const where = !f ? 'Tickets only (no delivery)' : f.type === 'pickup' ? 'PICKUP at studio' : `SHIP TO: ${b.name}, ${f.address.line1} ${f.address.line2}, ${f.address.city}, ${f.address.state} ${f.address.zip}`;
  notifyOwner(`New order ${result.orderId}`, `${b.name} <${b.email}> ${b.phone || ''} paid ${money(result.total)}\n${where}\n` + (result.lines || []).map(l => `${l.qty} × ${l.label}`).join('\n'));
  res.json(result);
}));

// ---- Time model: every booking occupies a window [start, end) in studio-local time ----
// Studio-local clock (set STUDIO_TIMEZONE on your host, e.g. America/Chicago; Render defaults to UTC).
// Timezone priority: config.json studio.timezone > STUDIO_TIMEZONE env var > the server's own zone.
const TZ = (() => {
  for (const z of [config.studio.timezone, process.env.STUDIO_TIMEZONE]) {
    if (!z) continue;
    try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch { console.warn(`Ignoring invalid timezone "${z}" (use names like America/Chicago)`); }
  }
  console.warn('No studio timezone set; using the server clock. Set studio.timezone in config.json.');
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
})();
function nowMin() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) / 60000;
}
const toMin = (date, time) => Date.parse(`${date}T${time}:00Z`) / 60000; // wall-clock minutes, timezone-independent
const R = config.reservations;
const P = config.parties;
const PARTY_MIN = P.durationMinutes || 180;   // how long a party holds the studio
const BUFFER = P.bufferMinutes ?? 30;         // setup/cleanup time before and after a party
const win = b => b.kind === 'party'
  ? { s: toMin(b.date, b.time) - BUFFER, e: toMin(b.date, b.time) + PARTY_MIN + BUFFER }
  : { s: toMin(b.date, b.time), e: toMin(b.date, b.time) + R.slotMinutes };
const overlaps = (a, b) => a.s < b.e && b.s < a.e;
// Closed dates: entries like { date: "2026-12-25", reason } or { from, to, reason } (inclusive). Plain "YYYY-MM-DD" strings also work.
function closedReason(date) {
  for (const c of config.closedDates || []) {
    const e = typeof c === 'string' ? { date: c } : c;
    if (e.date === date || (e.from && e.to && date >= e.from && date <= e.to)) return e.reason || 'The studio is closed that day.';
  }
  return null;
}
const slotsFor = date => closedReason(date) ? [] : (R.hours[String(new Date(date + 'T12:00:00').getDay())] || []);

// Returns a message if `cand` ({kind,date,time,partySize?}) can't be placed among `list`.
function conflict(cand, list) {
  const w = win(cand);
  if (cand.kind === 'reservation') {
    if (list.some(b => b.kind === 'party' && overlaps(w, win(b)))) return 'That time is reserved for a private event. Please pick another.';
    const seats = list.filter(b => b.kind === 'reservation' && b.date === cand.date && b.time === cand.time).reduce((n, b) => n + b.partySize, 0);
    if (R.capacityPerSlot - seats < cand.partySize) return 'Sorry, that time just filled up. Please pick another.';
  } else {
    if (list.some(b => b.kind === 'party' && overlaps(w, win(b)))) return 'That time overlaps another private event. Please choose another.';
    if (list.some(b => b.kind === 'reservation' && overlaps(w, win(b)))) return 'The studio already has Open Studio guests booked at that time. Please choose another.';
  }
  return null;
}
const isPast = (date, time) => toMin(date, time) <= nowMin();

// ---- Reservations ----
app.get('/api/reservations/availability', (req, res) => {
  const { date } = req.query;
  if (!isDate(date)) return res.status(400).json({ error: 'Bad date' });
  const list = bookings.active();
  const slots = slotsFor(date).map(time => {
    const blocked = conflict({ kind: 'reservation', date, time, partySize: 1 }, list);
    const used = list.filter(b => b.kind === 'reservation' && b.date === date && b.time === time).reduce((n, b) => n + b.partySize, 0);
    return { time, left: blocked ? 0 : Math.max(0, R.capacityPerSlot - used), available: !isPast(date, time) && !blocked };
  });
  res.json({ date, slots, closedReason: closedReason(date) });
});
app.post('/api/reservations', wrap(async (req, res) => {
  const { date, time, partySize, notes } = req.body;
  const b = buyer(req.body.buyer);
  const size = Math.floor(Number(partySize));
  if (!isDate(date) || !isTime(time) || !slotsFor(date).includes(time)) throw bad('That time isn\'t available.');
  if (!(size >= 1 && size <= R.maxPartySize)) throw bad(`Party size must be 1–${R.maxPartySize}. For larger groups, see Private Parties.`);
  if (closedReason(date)) throw bad(`We're closed that day (${closedReason(date)}). Please choose another date.`);
  if (isPast(date, time)) throw bad('That time has passed.');
  const cand = { kind: 'reservation', date, time, partySize: size };
  // Atomic: conflict check + save happen inside one lock, so two people can't take the same seats.
  const rec = await bookings.hold({ ...cand, notes: String(notes || '').slice(0, 500), contact: b }, list => conflict(cand, list));
  await sq.upsertCustomer(b).catch(e => console.warn('customer upsert failed', e.message));
  await bookings.confirm(rec.id);
  mail.send({ to: b.email, subject: `Reservation confirmed – ${date} at ${time}`, text: `Hi ${b.name},\n\nYou're booked for ${R.label} on ${date} at ${time} (${size} seat${size > 1 ? 's' : ''}).\nReference: ${rec.id}\n\n${config.studio.name}\n${config.studio.address}` }).catch(() => {});
  notifyOwner(`Reservation ${date} ${time} ×${size}`, `${b.name} <${b.email}> ${b.phone || ''}\n${notes || ''}`);
  res.json({ id: rec.id, date, time, partySize: size });
}));

// ---- Private parties (slot held -> Square deposit charged -> confirmed; released if payment fails) ----
app.post('/api/parties', wrap(async (req, res) => {
  const { date, time, guests, type, notes, sourceId } = req.body;
  const b = buyer(req.body.buyer);
  const n = Math.floor(Number(guests));
  if (!isDate(date) || !isTime(time) || !P.startTimes.includes(time)) throw bad('Please choose a date and start time.');
  if (closedReason(date)) throw bad(`We're closed that day (${closedReason(date)}). Please choose another date.`);
  if (isPast(date, time)) throw bad('That time has passed.');
  if (!(n >= P.minGuests && n <= P.maxGuests)) throw bad(`Parties are for ${P.minGuests}–${P.maxGuests} guests.`);
  if (P.depositCents > 0 && !sourceId) throw bad('Missing payment details for the deposit.');
  const cand = { kind: 'party', date, time };
  const rec = await bookings.hold({ ...cand, guests: n, type: String(type || '').slice(0, 60), notes: String(notes || '').slice(0, 1000), contact: b, depositCents: P.depositCents }, list => conflict(cand, list));
  let payment = null;
  try {
    if (P.depositCents > 0) payment = await sq.chargeDeposit({ amount: P.depositCents, note: `Party deposit ${date} ${time} (${rec.id})`, buyer: b, sourceId });
  } catch (e) { await bookings.release(rec.id); throw e; }
  await bookings.confirm(rec.id, { paymentId: payment && payment.paymentId });
  mail.send({ to: b.email, subject: `Party booked – ${date} at ${time}`, text: `Hi ${b.name},\n\nYour ${type || 'private'} party for ${n} guests is booked for ${date} at ${time}. We received your ${money(P.depositCents)} deposit${payment && payment.receiptUrl ? ` (receipt: ${payment.receiptUrl})` : ''}.\nWe'll be in touch to plan details.\nReference: ${rec.id}\n\n${config.studio.name}` }).catch(() => {});
  notifyOwner(`PARTY booked ${date} ${time} ×${n}`, `${b.name} <${b.email}> ${b.phone || ''}\n${type}\n${notes || ''}\nDeposit payment: ${payment && payment.paymentId}`);
  res.json({ id: rec.id, date, time, guests: n, receiptUrl: payment && payment.receiptUrl });
}));
// Start times that can't be booked on a date (overlap with parties or Open Studio reservations, or already past).
app.get('/api/parties/taken', (req, res) => {
  const { date } = req.query;
  if (!isDate(date)) return res.status(400).json({ error: 'Bad date' });
  const list = bookings.active();
  const closed = closedReason(date);
  res.json({ taken: closed ? P.startTimes : P.startTimes.filter(time => isPast(date, time) || conflict({ kind: 'party', date, time }, list)), closedReason: closed });
});

// ---- Newsletter ----
app.post('/api/newsletter', wrap(async (req, res) => {
  if (!isEmail(req.body.email)) throw bad('Please enter a valid email.');
  await sq.subscribe({ name: String(req.body.name || '').slice(0, 80), email: req.body.email.trim().toLowerCase() });
  res.json({ ok: true });
}));
// ---- Admin (Bearer ADMIN_TOKEN) ----
const admin = (req, res, next) => (process.env.ADMIN_TOKEN && req.get('authorization') === `Bearer ${process.env.ADMIN_TOKEN}`) ? next() : res.status(401).json({ error: 'Unauthorized' });
app.get('/api/admin/bookings', admin, (req, res) => res.json(bookings.all().filter(b => b.status !== 'released')));
app.post('/api/admin/bookings/:id/cancel', admin, wrap(async (req, res) => res.json(await bookings.cancel(req.params.id))));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`${config.studio.name} running at http://localhost:${port} — ${sq.DEMO ? 'DEMO mode (no Square token)' : 'Square ' + sq.ENV}`));
