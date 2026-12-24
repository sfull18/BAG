// Thin Square REST client (no SDK dependency) + demo-mode fallback.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ENV = (process.env.SQUARE_ENV || 'sandbox').toLowerCase();
const TOKEN = process.env.SQUARE_ACCESS_TOKEN || '';
const BASE = ENV === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
const CURRENCY = process.env.SQUARE_CURRENCY || 'USD';
const DEMO = !TOKEN;
const VERSION = '2025-10-16';

const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'demo.json'), 'utf8'));
const subsFile = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'demo-subscribers.json');

async function sq(method, urlPath, body) {
  const res = await fetch(BASE + urlPath, {
    method,
    headers: { 'Square-Version': VERSION, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data.errors && data.errors[0] && data.errors[0].detail) || `Square error ${res.status}`);
    err.square = data.errors; err.status = res.status;
    throw err;
  }
  return data;
}
const key = () => crypto.randomUUID();

// ---------- Catalog ----------
async function getCatalog() {
  if (DEMO) return demo.items;
  let cursor, objects = [], related = [];
  do {
    const q = new URLSearchParams({ types: 'ITEM,CATEGORY,IMAGE' });
    if (cursor) q.set('cursor', cursor);
    const d = await sq('GET', '/v2/catalog/list?' + q);
    objects = objects.concat(d.objects || []);
    cursor = d.cursor;
  } while (cursor);
  const cats = {}, imgs = {};
  objects.forEach(o => {
    if (o.type === 'CATEGORY') cats[o.id] = o.category_data.name;
    if (o.type === 'IMAGE') imgs[o.id] = o.image_data.url;
  });
  const items = objects.filter(o => o.type === 'ITEM' && !o.is_deleted && !o.item_data.is_archived).map(o => {
    const d = o.item_data;
    const catId = (d.categories && d.categories[0] && d.categories[0].id) || d.category_id;
    return {
      id: o.id, name: d.name,
      description: d.description || '',
      category: cats[catId] || 'Shop',
      // all item photos, then any variation-specific photos, de-duplicated, in Square's order
      images: [...new Set([...(d.image_ids || []), ...(d.variations || []).flatMap(v => v.item_variation_data.image_ids || [])].map(i => imgs[i]).filter(Boolean))],
      variations: (d.variations || []).filter(v => v.item_variation_data.price_money).map(v => ({
        id: v.id, name: v.item_variation_data.name,
        price: Number(v.item_variation_data.price_money.amount),
        track: !!v.item_variation_data.track_inventory, available: null,
      })),
    };
  }).filter(i => i.variations.length);
  // inventory
  const tracked = items.flatMap(i => i.variations).filter(v => v.track).map(v => v.id);
  if (tracked.length) {
    try {
      for (let i = 0; i < tracked.length; i += 100) {
        const inv = await sq('POST', '/v2/inventory/counts/batch-retrieve', {
          catalog_object_ids: tracked.slice(i, i + 100), location_ids: [process.env.SQUARE_LOCATION_ID], states: ['IN_STOCK'],
        });
        const byId = {};
        (inv.counts || []).forEach(c => { byId[c.catalog_object_id] = (byId[c.catalog_object_id] || 0) + Number(c.quantity); });
        items.forEach(it => it.variations.forEach(v => { if (v.track) v.available = byId[v.id] || 0; }));
      }
    } catch (e) { console.warn('Inventory lookup failed:', e.message); }
  }
  return items;
}

// ---------- Customers ----------
async function upsertCustomer({ name = '', email, phone }) {
  if (DEMO) return { id: 'demo-' + email };
  const found = await sq('POST', '/v2/customers/search', { query: { filter: { email_address: { exact: email } } } });
  if (found.customers && found.customers[0]) return found.customers[0];
  const [given, ...rest] = name.trim().split(/\s+/);
  const base = { idempotency_key: key(), given_name: given || undefined, family_name: rest.join(' ') || undefined, email_address: email };
  try { return (await sq('POST', '/v2/customers', { ...base, phone_number: phone || undefined })).customer; }
  catch (e) { return (await sq('POST', '/v2/customers', base)).customer; } // retry without phone if rejected
}

async function getGroupId(name) {
  const list = await sq('GET', '/v2/customers/groups');
  const g = (list.groups || []).find(x => x.name === name);
  if (g) return g.id;
  return (await sq('POST', '/v2/customers/groups', { idempotency_key: key(), group: { name } })).group.id;
}

async function subscribe({ name, email }) {
  if (DEMO) {
    const list = fs.existsSync(subsFile) ? JSON.parse(fs.readFileSync(subsFile, 'utf8')) : [];
    if (!list.find(s => s.email === email)) list.push({ id: 'demo-' + email, email, name });
    fs.writeFileSync(subsFile, JSON.stringify(list, null, 2));
    return;
  }
  const c = await upsertCustomer({ name, email });
  if (c.preferences && c.preferences.email_unsubscribed) {
    await sq('PUT', `/v2/customers/${c.id}`, { preferences: { email_unsubscribed: false } });
  }
  const gid = await getGroupId(process.env.NEWSLETTER_GROUP_NAME || 'Newsletter');
  await sq('PUT', `/v2/customers/${c.id}/groups/${gid}`);
}

// ---------- Orders & payments ----------
// Prices are always re-read from the catalog server-side; the browser only sends variation ids + quantities.
async function checkoutCart({ lines, buyer, sourceId, fulfillment }) {
  const catalog = await getCatalog();
  const vmap = {};
  catalog.forEach(i => i.variations.forEach(v => { vmap[v.id] = { item: i, v }; }));
  let total = 0;
  const clean = lines.map(l => {
    const hit = vmap[l.variationId];
    const qty = Math.floor(Number(l.qty));
    if (!hit || !(qty > 0) || qty > 20) throw Object.assign(new Error('Invalid cart item'), { status: 400 });
    if (hit.v.available !== null && hit.v.available !== undefined && qty > hit.v.available)
      throw Object.assign(new Error(`Only ${hit.v.available} left for ${hit.item.name} (${hit.v.name})`), { status: 409 });
    total += hit.v.price * qty;
    return { variationId: l.variationId, qty, label: `${hit.item.name} – ${hit.v.name}`, physical: !/workshop/i.test(hit.item.category) };
  });
  const needsDelivery = clean.some(l => l.physical);
  if (needsDelivery && !fulfillment) throw Object.assign(new Error('Please choose shipping or pickup.'), { status: 400 });
  const ful = needsDelivery ? fulfillment : null;
  if (DEMO) return { orderId: 'demo-order-' + Date.now(), paymentId: 'demo-payment', total, receiptUrl: null, demo: true, lines: clean, fulfillment: ful };

  const customer = await upsertCustomer(buyer);
  const order = (await sq('POST', '/v2/orders', {
    idempotency_key: key(),
    order: {
      location_id: process.env.SQUARE_LOCATION_ID, customer_id: customer.id,
      line_items: clean.map(l => ({ catalog_object_id: l.variationId, quantity: String(l.qty) })),
      fulfillments: ful ? [fulfillmentFor(ful, buyer)] : undefined,
    },
  })).order;
  const pay = (await sq('POST', '/v2/payments', {
    idempotency_key: key(), source_id: sourceId, location_id: process.env.SQUARE_LOCATION_ID,
    order_id: order.id, customer_id: customer.id, buyer_email_address: buyer.email,
    amount_money: { amount: Number(order.total_money.amount), currency: order.total_money.currency },
  })).payment;
  return { orderId: order.id, paymentId: pay.id, total: Number(order.total_money.amount), receiptUrl: pay.receipt_url, lines: clean, fulfillment: ful };
}

function fulfillmentFor(f, buyer) {
  const digits = String(buyer.phone || '').replace(/\D/g, '');
  const recipient = { display_name: buyer.name, email_address: buyer.email, phone_number: digits.length === 10 ? '+1' + digits : undefined };
  if (f.type === 'pickup') return { type: 'PICKUP', state: 'PROPOSED', pickup_details: { recipient, schedule_type: 'ASAP' } };
  const a = f.address;
  return { type: 'SHIPMENT', state: 'PROPOSED', shipment_details: { recipient: { ...recipient, address: {
    address_line_1: a.line1, address_line_2: a.line2 || undefined, locality: a.city, administrative_district_level_1: a.state, postal_code: a.zip, country: 'US' } } } };
}

async function chargeDeposit({ amount, note, buyer, sourceId }) {
  if (DEMO) return { paymentId: 'demo-payment', receiptUrl: null, demo: true };
  const customer = await upsertCustomer(buyer);
  const pay = (await sq('POST', '/v2/payments', {
    idempotency_key: key(), source_id: sourceId, location_id: process.env.SQUARE_LOCATION_ID,
    customer_id: customer.id, buyer_email_address: buyer.email, note,
    amount_money: { amount, currency: CURRENCY },
  })).payment;
  return { paymentId: pay.id, receiptUrl: pay.receipt_url };
}

module.exports = { DEMO, ENV, CURRENCY, getCatalog, upsertCustomer, subscribe, checkoutCart, chargeDeposit };
