# Studio site (Square-powered)

Workshop tickets, open-studio reservations, private parties (with deposit), an online shop, and a monthly newsletter sent to your Square customer directory.

## Quick start
```
npm install
cp .env.example .env     # leave SQUARE_ACCESS_TOKEN blank for DEMO mode
npm start                # http://localhost:3000
```

## Going live with Square
1. Create an app at developer.squareup.com. Copy the Application ID, an Access Token and your Location ID into `.env` (start with `SQUARE_ENV=sandbox`).
2. In the Square Dashboard > Items, build your catalog:
   - **Workshops**: items in a category whose name contains "Workshop". Each variation is one session/date (e.g. "Sat Jan 10 · 1:00 PM"). Turn on inventory tracking and set stock to the number of seats; the site shows "sold out" and blocks overselling.
   - **Shop**: any other category. Item photos added in Square appear automatically.
3. Test with Square's sandbox test cards, then switch to `SQUARE_ENV=production` with production credentials.
4. Deploy anywhere that runs Node 18+ (Render, Railway, Fly, a VPS) over HTTPS (required by Square's card form).

## How it works
- **Checkout**: the cart sends only variation IDs and quantities; the server re-prices from Square, creates a Square Order and charges it with a Web Payments SDK token. Buyers are saved to your Square Customer Directory.
- **Reservations & overlap protection**: every booking occupies a time window. A slot is held atomically before anything is confirmed, so two people can't take the same seats or the same party date. A private party takes the whole studio: it blocks Open Studio slots that overlap it (plus a buffer before and after) and can't be booked over existing reservations. Party duration and buffer default to 180 and 30 minutes; override with `parties.durationMinutes` / `parties.bufferMinutes` in `config.json`. Party deposits are charged only after the slot is held, and the hold is released if the card fails. Set `STUDIO_TIMEZONE` (e.g. `America/Chicago`) so "past" times use your local clock.
- **Booking admin page**: open `/admin` on your site and enter your `ADMIN_TOKEN` to see upcoming and past bookings by day, which are new since your last visit, cancel a booking (frees the slot), and download a CSV.
- **Parties**: date/time/guest request with a deposit (`config.json` > `parties.depositCents`) charged through Square. Set to 0 to skip.
- **Newsletter**: the signup form (and the checkout opt-in box) adds the person to your Square Customer Directory and to a "Newsletter" customer group. You send the monthly email from **Square Marketing** (Square Dashboard > Marketing), choosing the Newsletter group as the audience. Square handles unsubscribes and sending. Confirm Square Marketing's features and pricing for your plan.
- **Booking emails**: reservation/party confirmations use optional SMTP settings in `.env`; without them the site still works but doesn't email.

## Admin endpoints (Bearer ADMIN_TOKEN)
`GET /api/admin/bookings` · `POST /api/admin/bookings/:id/cancel`

## Customize
Branding, hours, capacity and party options: `config.json`. Look and feel: `public/style.css`.

## Known limits
- Reservations and parties live in a JSON file; swap `lib/bookings.js` for a database if you run multiple servers.
- Taxes, shipping and discounts aren't configured; add them to the order in `lib/square.js` > `checkoutCart`.
- Refunds and cancellations are handled in the Square Dashboard.
