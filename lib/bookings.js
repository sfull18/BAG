// JSON-file booking store with an in-process lock, atomic writes and expiring holds.
// Flow: hold() a slot (conflict-checked inside the lock) -> take payment -> confirm(); on failure release().
const fs = require('fs');
const path = require('path');
// Set DATA_DIR to a persistent disk path on your host (e.g. /var/data) so bookings survive restarts.
const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'bookings.json');
const HOLD_MS = 10 * 60 * 1000;

function load() { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []; }
function save(list) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(list, null, 2)); fs.renameSync(tmp, file); }

let chain = Promise.resolve();
const withLock = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

// A booking blocks time if it is confirmed, or held and the hold hasn't expired.
const isActive = b => b.status === 'confirmed' || (b.status === 'held' && new Date(b.holdExpires) > new Date());
const all = () => load();
const active = () => load().filter(isActive);

// conflict(activeBookings) should return an error message (string) if the new booking can't be placed.
function hold(rec, conflict) {
  return withLock(async () => {
    const msg = conflict(active());
    if (msg) throw Object.assign(new Error(msg), { status: 409 });
    const list = load();
    const r = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(), status: 'held', holdExpires: new Date(Date.now() + HOLD_MS).toISOString(), ...rec };
    list.push(r); save(list); return r;
  });
}
function update(id, patch) {
  return withLock(async () => {
    const list = load(), r = list.find(x => x.id === id);
    if (!r) throw Object.assign(new Error('Booking not found'), { status: 404 });
    Object.assign(r, patch); delete (patch.status === 'confirmed' ? r : {}).holdExpires;
    save(list); return r;
  });
}
const confirm = (id, patch = {}) => update(id, { ...patch, status: 'confirmed' });
const release = id => update(id, { status: 'released' }).catch(() => {});
const cancel = id => update(id, { status: 'cancelled', cancelledAt: new Date().toISOString() });
module.exports = { all, active, hold, confirm, release, cancel };
