# Garam Pani Queue

Hot-water slot booking for hostels & PGs so nobody wakes up at 6:45 AM to an ice-cold geyser.

## Architecture
- **Frontend**: Static HTML/CSS/JS (`frontend/`) hosted on AWS Amplify Hosting, polling `/board` every 3s with server-offset countdowns.
- **API Gateway HTTP API**: CORS-enabled HTTP API routing all 10 REST endpoints to a single Python 3.12 router Lambda (`src/api.py`).
- **Business Logic**: Pure Python rules engine (`src/rules.py`) enforcing daily quotas, rolling 7-day Prime Passes, Thanda Mode, waitlist priority, and 5 geyser states.
- **Storage**: Single-table DynamoDB (`QueueTable`) with on-demand capacity, conditional puts to prevent double-booking, TTL auto-cleanup, and one GSI (`GSI1`) for user quotas.
- **No-Show Automation**: Standard AWS Step Functions workflow (`BookingTimerStateMachine`) waits until `slot_start + grace`, checks status via `src/workflow.py`, and atomically releases no-shows to promote the fairest waitlisted resident.
- **Theme & Controls**: Includes a persisted Dark/Light mode pill toggle (nav + mobile menu, synced with OS preference) and keyboard-accessible animated segmented controls coupled with a live fire-and-snow canvas.

## Run modes

1. **(a) Local engine (used for the live demo — no backend servers)**
   - Configured via `API_URL: "local"` (or `""`) in `frontend/config.js`, running `frontend/engine.js` directly in the browser with `localStorage`, per-tab `sessionStorage` tokens, `BroadcastChannel` multi-tab sync, and a 1s in-engine no-show scheduler (45s grace in demo mode).
   - Hosted as a static site on **one AWS service**: drag-and-drop `garam-pani-frontend.zip` into **AWS Amplify Hosting** (or upload `frontend/` to **Amazon S3 Static Website Hosting** if Amplify is blocked).
   - **Limitation**: Mode (a) has no shared backend server, so residents in different tabs of the same browser see each other live, while users on different devices do not share state.

2. **(b) Full AWS serverless (ready in `template.yaml`)**
   - Deploy `template.yaml` (API Gateway HTTP API + Lambda + DynamoDB + Step Functions) once account/org SCP restrictions on those services are lifted, then point `frontend/config.js` `API_URL` at the deployed `ApiUrl` output.

Run local engine tests with Node.js:

```bash
node tests/engine.test.mjs
```

## Deploy Backend (Local or AWS CloudShell)

If SAM CLI is not installed (e.g. in a fresh environment):

```bash
pip install aws-sam-cli
```

Build and deploy the serverless stack:

```bash
sam build
sam deploy --guided
```

Accept the defaults when prompted (confirm IAM role creation and `ApiFunction` / `WorkflowFunction` deployment). Copy the **`ApiUrl`** output printed at the end of `sam deploy`.

## Configure & Deploy Frontend (Amplify Hosting)

1. Open `frontend/config.js` and replace `API_URL` with your deployed `ApiUrl` (no trailing slash):

   ```js
   window.GARAM_PANI_CONFIG = {
     API_URL: "https://xxxxxxxxxx.execute-api.ap-south-1.amazonaws.com",
   };
   ```

2. Zip the contents of `frontend/` (so `index.html` is at the root of the zip):

   ```bash
   cd frontend && zip -r ../garam-pani-frontend.zip . && cd ..
   ```

3. Open **AWS Amplify Hosting** in the AWS Console -> **Create new app** -> **Deploy without Git** -> drag-and-drop `garam-pani-frontend.zip` and deploy.

## Smoke Test (`curl`)

Replace `API_URL` with your deployed endpoint:

```bash
API_URL="https://xxxxxxxxxx.execute-api.ap-south-1.amazonaws.com"

# 1. Create hostel and capture join_code
CREATE_RES=$(curl -sS -X POST "$API_URL/hostels" \
  -H "Content-Type: application/json" \
  -d '{"name":"Hostel 4 - Himgiri"}')
echo "$CREATE_RES"
JOIN_CODE=$(echo "$CREATE_RES" | python3 -c "import sys,json; print(json.load(sys.stdin)['join_code'])")

# 2. Join hostel and capture Bearer token
JOIN_RES=$(curl -sS -X POST "$API_URL/join" \
  -H "Content-Type: application/json" \
  -d "{\"join_code\":\"$JOIN_CODE\",\"name\":\"Aarav\",\"room\":\"204\"}")
TOKEN=$(echo "$JOIN_RES" | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

# 3. Fetch live board
curl -sS "$API_URL/board" -H "Authorization: Bearer $TOKEN" | python3 -m json.tool | head -n 30
```

## 60-Second Judge Demo Flow

1. Open your Amplify URL with `?demo=1` appended (e.g. `https://main.xxxx.amplifyapp.com/?demo=1`).
2. Create a hostel (or join an existing one) to land on `#app` Live Board.
3. Click **Seed hostel** in the Judge Demo Controls panel — this loads 8 hostel residents, sets `Geyser A` to `STAYING_HOT`, `Geyser B` to `HEATING`, and schedules near-expiry bookings (`DEMO_GRACE_SECONDS=45`).
4. Watch the live countdown rings and wait ~45 seconds: Step Functions automatically marks Rohan's 7:00 AM slot as `NO_SHOW`, updates **Thanda Club**, promotes **Aman** (fewest prime slots used) from the waitlist, and posts the update to **Hostel Charcha** without a page reload.
5. Click **Create near-expiry booking** or book any free slot to test **Switch ON Geyser**, **"Garam pani aa gaya!"** confetti, and **I'm out, geyser free**.
