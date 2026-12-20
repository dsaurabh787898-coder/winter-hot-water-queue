# Garam Pani Queue

A hot-water slot booking app for hostels and PGs. In winter everyone wants the 7 AM geyser slot, so this keeps the queue fair without people fighting outside the bathroom door.

## How it works

- Create a hostel to get a 6-character join code, or join one with your name and room number.
- Book 15-minute slots for today or tomorrow (6–10 AM and 6–9 PM IST).
- **Fairness limits**: max 2 slots a day, max 1 prime slot (6:30–9:00 AM) a day, and 3 Prime Passes per rolling 7 days.
- **No-shows & strikes**: cancelling less than 30 minutes before your slot or missing check-in gives 1 strike. Two strikes in 7 days puts you in **Thanda Mode** (no prime slots for 48 hours).
- **Waitlist**: if a slot is full, join the waitlist. When someone cancels or misses their grace window, the person with the fewest prime slots used that week gets promoted automatically.
- **Hot handoff**: tap "Switch ON geyser" to start the heat timer, and tap "I'm out" when done so the next resident knows the tank is still hot.
- Includes a dark/light mode toggle (saved in `localStorage`) and a live board that updates across browser tabs.

## Run locally

No build step or backend server is needed. `frontend/config.js` is set to `"local"`, so everything runs in the browser using `frontend/engine.js` (`localStorage` for hostel data, `sessionStorage` per tab for your resident token, and `BroadcastChannel` to sync across tabs).

Start any static server from the repo root:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/frontend/` in two tabs to test different residents on the same board.

> Note: Since there is no shared backend server in local mode, people on different devices won't see each other's bookings.

## Try the demo (`?demo=1`)

Open `http://localhost:8080/frontend/?demo=1` (or append `?demo=1` to your hosted URL):

1. Create a hostel or join one.
2. Click **Seed hostel** in the Judge Demo panel to load 8 residents, heating/hot-handoff geysers, and a near-expiry booking.
3. Wait about 45 seconds — Rohan's slot expires, he drops into **Thanda Club**, and Aman moves up from the waitlist automatically.
4. Use **Create near-expiry booking** to test the 45-second auto-release yourself.

## Deploy static site

Upload the contents of `frontend/` directly to an **Amazon S3** static website bucket, or zip `frontend/` and drop it into **AWS Amplify Hosting**:

```bash
cd frontend && zip -r ../garam-pani-frontend.zip . && cd ..
```

## Tests

Run the engine test suite with Node.js:

```bash
node tests/engine.test.mjs
```

## Repo layout

- `frontend/` — static HTML, CSS, and JS (`engine.js` handles all rules, storage, and the 1-second no-show timer)
- `tests/` — plain Node tests for quotas, strikes, waitlist promotion, and geyser states
- `template.yaml` and `src/` — unused right now (kept from the original AWS Lambda/DynamoDB/Step Functions setup if we ever switch back to a backend)
