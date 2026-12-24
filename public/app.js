(() => {
const $ = s => document.querySelector(s);
const money = c => '$' + (c / 100).toFixed(2).replace(/\.00$/, '');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = async (path, opts) => {
  const r = await fetch(path, opts && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
};
const say = (el, text, ok) => { el.textContent = text; el.className = 'msg ' + (text ? (ok ? 'ok' : 'err') : ''); };

let cfg, catalog = { workshops: [], products: [] }, cart = [];
try { cart = JSON.parse(localStorage.getItem('cart') || '[]'); } catch {}
const saveCart = () => { try { localStorage.setItem('cart', JSON.stringify(cart)); } catch {} };

// ---------- Square payments ----------
let payments;
async function loadSquare() {
  if (cfg.demo || payments) return;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = cfg.env === 'production' ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js';
    s.onload = res; s.onerror = () => rej(new Error('Could not load Square')); document.head.appendChild(s);
  });
  payments = window.Square.payments(cfg.appId, cfg.locationId);
}
async function mountCard(selector) {
  if (cfg.demo) { $(selector).innerHTML = '<p class="muted">Demo mode: no card needed.</p>'; return { tokenize: async () => 'demo', destroy() {} }; }
  await loadSquare();
  const card = await payments.card();
  await card.attach(selector);
  return { tokenize: async () => {
    const r = await card.tokenize();
    if (r.status !== 'OK') throw new Error((r.errors && r.errors[0] && r.errors[0].message) || 'Card details look incorrect.');
    return r.token;
  }, destroy: () => card.destroy() };
}

// ---------- Image carousel (swipe / arrows / dots) ----------
function carousel(it) {
  const imgs = it.images || (it.image ? [it.image] : []);
  if (!imgs.length) return `<div class="thumb">${esc(it.name[0])}</div>`;
  const slides = imgs.map((src, i) => `<img src="${esc(src)}" alt="${esc(it.name)} photo ${i + 1} of ${imgs.length}" loading="${i ? 'lazy' : 'eager'}">`).join('');
  if (imgs.length === 1) return `<div class="thumb">${slides}</div>`;
  return `<div class="thumb carousel" role="group" aria-roledescription="carousel" aria-label="${esc(it.name)} photos">
    <div class="track" tabindex="0">${slides}</div>
    <button type="button" class="car-btn prev" data-dir="-1" aria-label="Previous photo">‹</button>
    <button type="button" class="car-btn next" data-dir="1" aria-label="Next photo">›</button>
    <div class="dots">${imgs.map((_, i) => `<span class="dot${i ? '' : ' on'}"></span>`).join('')}</div></div>`;
}
document.addEventListener('click', e => {
  const b = e.target.closest('.car-btn'); if (!b) return;
  const t = b.parentElement.querySelector('.track');
  t.scrollBy({ left: Number(b.dataset.dir) * t.clientWidth, behavior: 'smooth' });
});
document.addEventListener('scroll', e => {
  const t = e.target; if (!(t.classList && t.classList.contains('track'))) return;
  const i = Math.round(t.scrollLeft / t.clientWidth);
  t.parentElement.querySelectorAll('.dot').forEach((d, n) => d.classList.toggle('on', n === i));
}, true);
document.addEventListener('keydown', e => {
  const t = e.target; if (!(t.classList && t.classList.contains('track')) || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault(); t.scrollBy({ left: (e.key === 'ArrowRight' ? 1 : -1) * t.clientWidth, behavior: 'smooth' });
});

// ---------- Full-width craft gallery (edited in config.json > "gallery") ----------
let galItems = [];
function renderGallery(g) {
  const sec = $('#crafts');
  if (!g || !(g.items || []).length) { sec.hidden = true; document.querySelector('.nav nav a[href="#crafts"]').hidden = true; return; }
  galItems = g.items;
  $('#gal-title').textContent = g.title || 'Gallery'; $('#gal-sub').textContent = g.subtitle || '';
  $('#gallery-grid').innerHTML = g.items.map((it, i) => `<div class="slide"><button type="button" class="tile tone${i % 6}" data-i="${i}" aria-label="${esc(it.title)}${it.image ? ' (enlarge photo)' : ''}">
    ${it.image ? `<img src="${esc(it.image)}" alt="${esc(it.title)}" loading="lazy">` : `<span class="ph">${esc(it.title)}</span>`}
    <span class="cap"><strong>${esc(it.title)}</strong>${it.caption ? `<small>${esc(it.caption)}</small>` : ''}</span></button></div>`).join('');
  setupGalleryCarousel(g.title || 'Gallery');
}

// The gallery is a carousel at every width: swipe, prev/next buttons, arrow keys, live position text.
const galMQ = window.matchMedia('all'); // carousel at every width
function setupGalleryCarousel(title) {
  const wrap = $('#gal-wrap'), grid = $('#gallery-grid'), slides = [...grid.querySelectorAll('.slide')], n = slides.length;
  const behavior = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  const current = () => {
    const mid = grid.scrollLeft + grid.clientWidth / 2;
    let best = 0, d = Infinity;
    slides.forEach((s, i) => { const dist = Math.abs(s.offsetLeft + s.offsetWidth / 2 - mid); if (dist < d) { d = dist; best = i; } });
    return best;
  };
  const go = i => {
    i = Math.max(0, Math.min(n - 1, i));
    grid.scrollTo({ left: slides[i].offsetLeft - (grid.clientWidth - slides[i].offsetWidth) / 2, behavior: behavior() });
  };
  const status = () => {
    const i = current();
    $('#gal-status').textContent = `Project ${i + 1} of ${n}: ${galItems[i].title}`;
    $('#gal-prev').disabled = i === 0; $('#gal-next').disabled = i === n - 1;
  };
  const apply = () => {
    const m = galMQ.matches;
    const set = (el, o) => Object.entries(o).forEach(([k, v]) => m ? el.setAttribute(k, v) : el.removeAttribute(k));
    set(wrap, { role: 'group', 'aria-roledescription': 'carousel', 'aria-label': title });
    slides.forEach((s, i) => set(s, { role: 'group', 'aria-roledescription': 'slide', 'aria-label': `${i + 1} of ${n}` }));
    if (m) status();
  };
  grid.addEventListener('scroll', () => { if (galMQ.matches) { clearTimeout(grid._t); grid._t = setTimeout(status, 80); } }, { passive: true });
  $('#gal-prev').onclick = () => go(current() - 1);
  $('#gal-next').onclick = () => go(current() + 1);
  grid.addEventListener('keydown', e => {
    if (!galMQ.matches || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const i = slides.findIndex(s => s.contains(document.activeElement)); if (i < 0) return;
    const j = Math.max(0, Math.min(n - 1, i + (e.key === 'ArrowRight' ? 1 : -1)));
    e.preventDefault(); slides[j].querySelector('.tile').focus({ preventScroll: true }); go(j);
  });
  galMQ.addEventListener('change', apply); apply();
}
$('#gallery-grid').addEventListener('click', e => {
  const t = e.target.closest('.tile'); if (!t) return;
  const it = galItems[Number(t.dataset.i)]; if (!it.image) return;
  $('#lb-img').src = it.image; $('#lb-img').alt = it.title;
  $('#lb-cap').innerHTML = `<strong>${esc(it.title)}</strong> ${esc(it.caption || '')}`;
  $('#lightbox').showModal();
});
$('#lightbox').addEventListener('click', e => { if (e.target.id === 'lightbox' || e.target.closest('.x')) e.currentTarget.close(); });

// ---------- In-store activities (edited in config.json > "activities") ----------
function renderActivities(list) {
  const sec = $('#activities');
  if (!list.length) { sec.hidden = true; document.querySelector('.nav nav a[href="#activities"]').hidden = true; return; }
  $('#activity-grid').innerHTML = list.map(a => {
    const imgs = a.images || (a.image ? [a.image] : []);
    const pic = carousel({ name: a.title, images: imgs });
    const link = a.link && a.linkLabel ? `<a class="btn sm ghost" href="${esc(a.link)}">${esc(a.linkLabel)}</a>` : '';
    return `<article class="item act">${pic}<div class="item-body">
      ${a.tag ? `<span class="chip">${esc(a.tag)}</span>` : ''}<h3>${esc(a.title)}</h3><p>${esc(a.description)}</p>
      ${a.schedule ? `<p class="when">🗓 ${esc(a.schedule)}</p>` : ''}${link ? `<div class="buy">${link}</div>` : ''}</div></article>`;
  }).join('');
}

// ---------- Catalog ----------
function itemCard(it, kind) {
  const prices = it.variations.map(v => v.price), min = Math.min(...prices);
  const opts = it.variations.map(v => {
    const out = v.available !== null && v.available !== undefined && v.available <= 0;
    const low = v.available > 0 && v.available <= 5 ? ` — ${v.available} left` : '';
    return `<option value="${esc(v.id)}" ${out ? 'disabled' : ''}>${esc(v.name)} · ${money(v.price)}${out ? ' — sold out' : low}</option>`;
  }).join('');
  const anyOpen = it.variations.some(v => v.available === null || v.available === undefined || v.available > 0);
  return `<article class="item" data-id="${esc(it.id)}">
    ${carousel(it)}
    <div class="item-body"><h3>${esc(it.name)}</h3><p>${esc(it.description)}</p>
    <p><strong style="color:var(--ink)">${it.variations.length > 1 && min !== Math.max(...prices) ? 'From ' : ''}${money(min)}</strong></p>
    <div class="buy">${it.variations.length > 1 || kind === 'workshop' ? `<select aria-label="Option">${opts}</select>` : `<select hidden>${opts}</select>`}
    <button class="btn sm add" ${anyOpen ? '' : 'disabled'}>${anyOpen ? (kind === 'workshop' ? 'Get tickets' : 'Add') : 'Sold out'}</button></div></div></article>`;
}
async function loadCatalog() {
  try { catalog = await api('/api/catalog'); } catch (e) { $('#workshop-grid').innerHTML = $('#product-grid').innerHTML = `<p class="err msg">${esc(e.message)}</p>`; return; }
  $('#workshop-grid').innerHTML = catalog.workshops.map(i => itemCard(i, 'workshop')).join('') || '<p class="muted">New workshops coming soon.</p>';
  $('#product-grid').innerHTML = catalog.products.map(i => itemCard(i, 'product')).join('') || '<p class="muted">The shop is restocking.</p>';
}
document.addEventListener('click', e => {
  const btn = e.target.closest('.add'); if (!btn) return;
  const card = btn.closest('.item'), vid = card.querySelector('select').value;
  addToCart(vid); openDrawer();
});
const findVar = id => { for (const it of [...catalog.workshops, ...catalog.products]) for (const v of it.variations) if (v.id === id) return { it, v }; };

// ---------- Cart ----------
function addToCart(id) {
  const hit = findVar(id); if (!hit) return;
  const line = cart.find(l => l.id === id);
  const cap = hit.v.available ?? 20;
  if (line) line.qty = Math.min(line.qty + 1, cap, 20); else cart.push({ id, qty: 1 });
  renderCart();
}
function renderCart() {
  cart = cart.filter(l => findVar(l.id));
  saveCart();
  $('#cart-count').textContent = cart.reduce((n, l) => n + l.qty, 0);
  let total = 0;
  $('#cart-lines').innerHTML = cart.length ? cart.map(l => {
    const { it, v } = findVar(l.id); total += v.price * l.qty;
    return `<div class="line"><div><strong>${esc(it.name)}</strong><br><small>${esc(v.name)}</small>
      <div class="qty"><button data-d="-1" data-id="${esc(l.id)}" aria-label="Less">−</button>${l.qty}<button data-d="1" data-id="${esc(l.id)}" aria-label="More">+</button>
      <button class="link" data-rm="${esc(l.id)}">Remove</button></div></div><div>${money(v.price * l.qty)}</div></div>`;
  }).join('') : '<p class="muted" style="padding:20px 0">Your cart is empty.</p>';
  $('#cart-total').textContent = money(total);
  $('#checkout-btn').disabled = !cart.length;
}
$('#cart-lines').addEventListener('click', e => {
  const t = e.target, id = t.dataset.id || t.dataset.rm; if (!id) return;
  const l = cart.find(x => x.id === id); if (!l) return;
  if (t.dataset.rm) cart = cart.filter(x => x !== l);
  else { const cap = findVar(id).v.available ?? 20; l.qty = Math.max(0, Math.min(l.qty + Number(t.dataset.d), cap, 20)); if (!l.qty) cart = cart.filter(x => x !== l); }
  renderCart();
});
const openDrawer = () => { $('#drawer').classList.add('open'); $('#scrim').hidden = false; };
const closeDrawer = () => { $('#drawer').classList.remove('open'); $('#scrim').hidden = true; };
$('#cart-open').onclick = openDrawer; $('#cart-close').onclick = closeDrawer; $('#scrim').onclick = closeDrawer;

// ---------- Checkout ----------
let coCard;
const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const isPhysical = id => { const h = findVar(id); return !!h && catalog.products.includes(h.it); };
const needsDelivery = () => cart.some(l => isPhysical(l.id));
function syncShip() {
  const f = $('#checkout-form'), ship = needsDelivery(), mode = f.fulfillment.value;
  $('#ship-box').hidden = !ship;
  $('#ship-fields').hidden = mode === 'pickup';
  ['line1', 'city', 'state', 'zip'].forEach(n => { f[n].required = ship && mode === 'shipment'; });
  const sc = cfg.shipping || {};
  $('#ship-info').textContent = mode === 'pickup' ? `${sc.pickupInstructions || ''} ${cfg.studio.address ? 'Pickup address: ' + cfg.studio.address : ''}` : (sc.processingTime || '');
}
$('#checkout-form').state.innerHTML = '<option value="">State</option>' + STATES.map(s => `<option>${s}</option>`).join('');
$('#checkout-form').addEventListener('change', e => { if (e.target.name === 'fulfillment') syncShip(); });
$('#checkout-btn').onclick = async () => {
  closeDrawer();
  $('#pickup-opt').hidden = !(cfg.shipping && cfg.shipping.pickupEnabled);
  $('#checkout-form').fulfillment.value = 'shipment'; syncShip();
  let total = 0;
  $('#checkout-summary').innerHTML = cart.map(l => { const { it, v } = findVar(l.id); total += v.price * l.qty; return `<div><span>${l.qty} × ${esc(it.name)} <small>(${esc(v.name)})</small></span><span>${money(v.price * l.qty)}</span></div>`; }).join('') + `<div><strong>Total</strong><strong>${money(total)}</strong></div>`;
  $('#pay-btn').textContent = 'Pay ' + money(total);
  $('#checkout-form').hidden = false; $('#checkout-done').hidden = true; say($('#checkout-msg'), '');
  $('#checkout').showModal();
  try { coCard = await mountCard('#checkout-card'); } catch (e) { say($('#checkout-msg'), e.message); }
};
$('#checkout').addEventListener('close', () => { coCard && coCard.destroy(); coCard = null; });
$('#checkout-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target), btn = $('#pay-btn'); btn.disabled = true; say($('#checkout-msg'), 'Processing…', true);
  try {
    const sourceId = await coCard.tokenize();
    const buyer = { name: f.get('name'), email: f.get('email'), phone: f.get('phone') };
    const fulfillment = needsDelivery() ? (f.get('fulfillment') === 'pickup' ? { type: 'pickup' } : { type: 'shipment', address: { line1: f.get('line1'), line2: f.get('line2'), city: f.get('city'), state: f.get('state'), zip: f.get('zip') } }) : undefined;
    const r = await api('/api/checkout', { lines: cart.map(l => ({ variationId: l.id, qty: l.qty })), buyer, sourceId, fulfillment });
    if (f.get('news')) api('/api/newsletter', { name: buyer.name, email: buyer.email }).catch(() => {});
    cart = []; renderCart();
    $('#checkout-form').hidden = true;
    const d = $('#checkout-done'); d.hidden = false;
    d.innerHTML = `<h3>Thank you!</h3><p>Your payment of ${money(r.total)} went through.${r.receiptUrl ? ` <a href="${esc(r.receiptUrl)}" target="_blank" rel="noopener">View receipt</a>` : ''}</p><p>${r.fulfillment ? (r.fulfillment.type === 'pickup' ? `Pick up at the studio: ${esc(cfg.studio.address)}. We'll email you when it's ready.` : `Shipping to ${esc(r.fulfillment.address.line1)}, ${esc(r.fulfillment.address.city)}, ${esc(r.fulfillment.address.state)} ${esc(r.fulfillment.address.zip)}. ${esc((cfg.shipping || {}).processingTime || '')}`) : 'Your tickets are confirmed. A receipt has been emailed to you.'}</p><p class="muted">Order ${esc(r.orderId)}${r.demo ? ' (demo)' : ''}</p><button class="btn" onclick="document.getElementById('checkout').close()">Close</button>`;
    loadCatalog();
  } catch (err) { say($('#checkout-msg'), err.message); }
  btn.disabled = false;
});

// ---------- Reservations ----------
let chosenTime = null;
function dateBounds(input, days) {
  const d = new Date(); const iso = x => new Date(x.getTime() - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  input.min = iso(d); d.setDate(d.getDate() + days); input.max = iso(d);
}
async function loadSlots() {
  const date = $('#res-form [name=date]').value; chosenTime = null; if (!date) return;
  const box = $('#slots'); box.innerHTML = '<span class="muted">Loading…</span>';
  const { slots, closedReason } = await api('/api/reservations/availability?date=' + date);
  if (closedReason) { box.innerHTML = `<span class="muted">We're closed that day (${esc(closedReason)}). Please try another date.</span>`; return; }
  const want = Number($('#res-form [name=partySize]').value);
  box.innerHTML = slots.length ? slots.map(s => `<button type="button" class="slot" data-t="${s.time}" aria-pressed="false" ${s.available && s.left >= want ? '' : 'disabled'}>${fmtTime(s.time)}<small>${s.available ? s.left + ' left' : 'full'}</small></button>`).join('') : '<span class="muted">Closed that day — try another date.</span>';
}
const fmtTime = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
$('#slots').addEventListener('click', e => {
  const b = e.target.closest('.slot'); if (!b || b.disabled) return;
  document.querySelectorAll('.slot').forEach(x => x.setAttribute('aria-pressed', 'false'));
  b.setAttribute('aria-pressed', 'true'); chosenTime = b.dataset.t;
});
$('#res-form [name=date]').addEventListener('change', loadSlots);
$('#res-form [name=partySize]').addEventListener('change', loadSlots);
$('#res-form').addEventListener('submit', async e => {
  e.preventDefault(); const f = new FormData(e.target), msg = $('#res-msg');
  if (!chosenTime) return say(msg, 'Please choose a time.');
  try {
    const r = await api('/api/reservations', { date: f.get('date'), time: chosenTime, partySize: f.get('partySize'), notes: f.get('notes'), buyer: { name: f.get('name'), email: f.get('email'), phone: f.get('phone') } });
    say(msg, `You're booked for ${r.date} at ${fmtTime(r.time)} (${r.partySize} seat${r.partySize > 1 ? 's' : ''}). Reference ${r.id}.`, true);
    e.target.reset(); $('#slots').innerHTML = '<span class="muted">Choose a date to see times.</span>';
  } catch (err) { say(msg, err.message); loadSlots(); }
});

// ---------- Parties ----------
let partyCard;
async function setupParty() {
  const P = cfg.parties, f = $('#party-form');
  $('#party-sub').textContent = `For ${P.minGuests}–${P.maxGuests} guests. A ${money(P.depositCents)} deposit holds your date.`;
  f.type.innerHTML = P.types.map(t => `<option>${esc(t)}</option>`).join('');
  f.time.innerHTML = P.startTimes.map(t => `<option value="${t}">${fmtTime(t)}</option>`).join('');
  f.guests.min = P.minGuests; f.guests.max = P.maxGuests; f.guests.value = P.minGuests;
  dateBounds(f.date, 365);
  if (P.depositCents > 0) {
    $('#deposit-line').textContent = `Deposit due now: ${money(P.depositCents)}`;
    // mount the card form once the section scrolls into view
    new IntersectionObserver(async (en, ob) => { if (en[0].isIntersecting) { ob.disconnect(); try { partyCard = await mountCard('#party-card'); } catch (e) { say($('#party-msg'), e.message); } } }, { rootMargin: '300px' }).observe(f);
  } else document.querySelector('.pay-box').hidden = true;
  const refresh = async () => {
    if (!f.date.value) return;
    const { taken, closedReason } = await api('/api/parties/taken?date=' + f.date.value);
    say($('#party-msg'), closedReason ? `We're closed that day (${closedReason}). Please choose another date.` : '');
    [...f.time.options].forEach(o => { o.disabled = taken.includes(o.value); });
    if (f.time.selectedOptions[0]?.disabled) f.time.value = ([...f.time.options].find(o => !o.disabled) || {}).value;
  };
  f.date.addEventListener('change', refresh);
  f.addEventListener('submit', async e => {
    e.preventDefault(); const d = new FormData(f), msg = $('#party-msg'), btn = $('#party-submit'); btn.disabled = true; say(msg, 'Booking…', true);
    try {
      const sourceId = P.depositCents > 0 ? await partyCard.tokenize() : undefined;
      const r = await api('/api/parties', { date: d.get('date'), time: d.get('time'), guests: d.get('guests'), type: d.get('type'), notes: d.get('notes'), sourceId, buyer: { name: d.get('name'), email: d.get('email'), phone: d.get('phone') } });
      say(msg, `Party booked for ${r.date} at ${fmtTime(r.time)}! Deposit received — we'll email you to plan the details.`, true);
      f.reset(); f.guests.value = P.minGuests;
    } catch (err) { say(msg, err.message); }
    btn.disabled = false;
  });
}

// ---------- Newsletter ----------
$('#news-form').addEventListener('submit', async e => {
  e.preventDefault(); const f = new FormData(e.target), msg = $('#news-msg');
  try { await api('/api/newsletter', { name: f.get('name'), email: f.get('email') }); say(msg, 'You\'re on the list. Thank you!', true); e.target.reset(); }
  catch (err) { say(msg, err.message); }
});

// ---------- Init ----------
(async () => {
  cfg = await api('/api/config');
  const s = cfg.studio; document.title = s.name; $('#brand').textContent = s.name; $('#tagline').textContent = s.tagline;
  $('#f-name').textContent = s.name; $('#f-addr').textContent = s.address; $('#f-contact').textContent = `${s.phone} · ${s.email}`;
  $('#demo-banner').hidden = !cfg.demo;
  const R = cfg.reservations; $('#res-title').textContent = R.label; $('#res-desc').textContent = R.description;
  $('#res-form [name=partySize]').innerHTML = Array.from({ length: R.maxPartySize }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  dateBounds($('#res-form [name=date]'), R.daysAhead);
  renderGallery(cfg.gallery);
  renderActivities(cfg.activities || []);
  await loadCatalog(); renderCart(); setupParty();
})();
})();
