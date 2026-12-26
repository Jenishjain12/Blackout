# BLACKOUT // Pravah 2027 (SKIT Jaipur)

Production-ready, mobile-first web platform for **BLACKOUT** — a campus-wide stealth elimination game running at **Pravah 2027, SKIT Jaipur**.

Optimized for **₹0 hosting cost** (Firebase Spark free tier + Vercel Hobby free tier) with **cheat-resistant server-side transactions**:
- Closed Hamiltonian target loop (`P0 → P1 → ... → Pn-1 → P0`)
- Atomic elimination & target inheritance inside Firestore transactions
- Foldable A4 QR badge & outdoor checkpoint poster Print Studio (`window.print()`)
- Blackout Waves (anti-camping check-ins with broad sector pings)
- Strict anti-leak public feed (`Anonymized | Delayed | Full`)
- 16:9 widescreen LED ticker (`/display`), mobile Player HUD (`/play`), Volunteer Marshal console (`/marshal`), and Coordinator Control Tower (`/admin`)
- Built-in **Committee Demo Simulator** to showcase the full game in 60 seconds

---

## 1. Local Setup

```bash
npm install
cp .env.example .env.local
```

Fill in `.env.local` using the Firebase setup steps below, then run:

```bash
npm run dev
```

Verify types, unit tests, and production build:

```bash
npm run typecheck
npm run test
npm run build
```

---

## 2. Firebase Project Setup (Free Spark Plan)

1. Go to [Firebase Console](https://console.firebase.google.com/) and create a project (e.g., `blackout-pravah-2027`). Stay on the **Spark (Free)** plan — no Cloud Functions or billing card needed.
2. **Authentication → Sign-in method:**
   - Enable **Anonymous** (for participants claiming lanyard badges).
   - Enable **Email/Password** (for Coordinators/Admins).
3. **Authentication → Users:**
   - Click **Add user** and create your coordinator login (e.g., `coordinator@skit.ac.in`).
   - Add that exact email to `ADMIN_ALLOWED_EMAILS` in `.env.local` / Vercel.
4. **Firestore Database:**
   - Create database in **Production mode** (region `asia-south1` Mumbai for lowest latency in Jaipur).
   - Deploy `firestore.rules` and `firestore.indexes.json`:
     ```bash
     npx firebase-tools login
     npx firebase-tools deploy --only firestore:rules,firestore:indexes --project <YOUR_PROJECT_ID>
     ```
     *(Or paste `firestore.rules` directly inside Console → Firestore → Rules → Publish.)*
5. **Client Config:**
   - Project Settings → General → Add Web App → copy values into `NEXT_PUBLIC_FIREBASE_*`.
6. **Server Admin SDK:**
   - Project Settings → Service accounts → **Generate new private key**.
   - Copy `project_id`, `client_email`, and `private_key` (keeping `\n` escapes) into `FIREBASE_ADMIN_*`.
7. **Secrets & Marshal PINs:**
   ```bash
   openssl rand -hex 32   # -> SESSION_SECRET
   openssl rand -hex 16   # -> BACKUP_CODE_SALT
   ```
   Set `MARSHAL_PINS="M01:4829,M02:7314,M03:9052"` (one unique PIN per volunteer).

---

## 3. Deploying to Vercel (Free Hobby Plan)

1. Push this repository to GitHub/GitLab.
2. Import into [Vercel](https://vercel.com/).
3. Paste all variables from `.env.local` into **Project Settings → Environment Variables**.
4. Deploy!
   - Optional Mumbai region pin for lowest latency from SKIT Jaipur (create `vercel.json` only if you want to pin the region):
     ```json
     { "regions": ["bom1"] }
     ```
   - Before Pravah doors open, set `CAMPUS_NAT_RELAXED_IP_LIMITS="true"` and `ALLOW_DEMO_MODE="false"` in Vercel Production Environment Variables.
5. Add your Vercel domain (`your-app.vercel.app`) to **Firebase Console → Authentication → Settings → Authorized domains**.

---

## 4. Event-Day Runbook

### Pre-Event (T-2 Days): Print Badges & Posters
1. Sign in to `/admin` → **Players** tab → paste/import CSV (`Name, Branch, Year, RollNo`).
2. Switch to **Print Studio**:
   - **Foldable Badges:** Print A4 sheets, cut outer borders, fold along center dashed crease so the **Target QR** and **4-Digit Backup Code** stay hidden inside. Slip into lanyards with the Name + Join Code facing outward.
   - **Checkpoint Posters:** Print 1 full A4 page per outdoor sector and tape in shaded outdoor spots (`Main Ground Hub`, `Central Lawn`, `Canteen Outskirts`, `OAT Perimeter`, etc. — all editable under **Waves & Sectors**).

### Check-In & Launch (T-45 min)
1. Volunteers open `/marshal`, enter their shift PIN, and check players in as they collect lanyards.
2. Players visit `/` on their phone browser, enter their 6-character **Join Code** (or scan Claim QR), and accept the **Safety Rules Contract**.
3. Event Lead opens `/display` on the auditorium/ground LED screen (press fullscreen button; Wake Lock stays active).
4. In `/admin` → **Overview**, click **Build Closed Loop** (starts Head Start scatter countdown), then **Go Live (Hunt)** when ready.

### Running Blackout Waves & Disputes
- Every ~40–45 min, go to `/admin` → **Waves & Sectors** → **Trigger Blackout Wave** (10–12 min). Players scan any outdoor Checkpoint QR poster via `/play`.
- When timer expires, click **Close Wave & Expose Campers** — broad sector pings appear *only* on each camper's hunter's Target Card.
- Use **Emergency Pause** if weather or safety calls for a hold.
- Review any player-filed disputes under `/admin` → **Disputes & Audit Log** with one-click **Uphold & Revert Tag** (restores `Hunter → Target → InheritedTarget` atomically).

---

## 5. Committee Demo Mode (60-Second Faculty Showcase)

1. Open `/admin` → **Demo Mode**.
2. Click **1. Seed 16 Demo Players** (flagged `isDemo: true`).
3. Click **2. Open `/display` Tab** and drag it to the projector.
4. Click **3. Auto-Simulate Next Event** repeatedly to demo live eliminations, Blackout Waves, camper exposure pings, shrinking outer sectors, and Finale 1v1!
5. When finished, click **Wipe Demo Data Only** — real student registrations stay completely untouched.

---

## 6. Architecture & Security Summary

- **Zero direct client writes:** `firestore.rules` denies all client writes and blocks all reads on `players_admin`, `audit_log`, `waves`, `checkpoints`, and `disputes`.
- **Anti-DevTools privacy:** `players_private/{uid}` is strictly scoped to `request.auth.uid == uid` and **never** contains `hunterId`, `qrToken`, or `backupCode`. `public_events` never stores raw hunter names while `attributionMode` is `ANONYMIZED` or `DELAYED`.
- **Brute-force protection:** 4-digit backup codes are salted SHA-256 hashed, verified via `crypto.timingSafeEqual`, and rate-limited (5 wrong tries in 2 minutes → 3-minute HTTP 429 lockout).
- **Typed QR prefixes:** `BLK:CLAIM:`, `BLK:TAG:`, and `BLK:CHK:` prevent cross-scan confusion with clear error guidance.

---

## 7. Pre-Fest Security & Print Checklist

1. **Generate strong production secrets (`openssl rand -hex 32`):**
   - Set `SESSION_SIGNING_SECRET`, `CHECKPOINT_HMAC_SECRET`, `RATE_LIMIT_SALT`, and `BACKUP_CODE_SALT` in Vercel Environment Variables (server fails closed in production if missing/weak).
2. **Deploy hardened Firestore Rules & Indexes:**
   - Publish [firestore.rules](file:///Users/jenishjain/Event%20Blackout/firestore.rules) and [firestore.indexes.json](file:///Users/jenishjain/Event%20Blackout/firestore.indexes.json) (`compliance_reports`, `anomaly_alerts`, and `rate_limits` are explicitly closed to clients).
3. **Lock down Demo Mode once real check-in starts:**
   - Set `ALLOW_DEMO_MODE="false"` in Vercel and redeploy.
4. **Campus Wi-Fi NAT Toggle:**
   - If many players share SKIT Wi-Fi NAT during check-in, enable `CAMPUS_NAT_RELAXED_IP_LIMITS="true"` (or toggle in `/admin` → **Anomalies**).
5. **Matte Badge Printing:**
   - Print A4 sheets on **matte cardstock** (or matte laminate) — never glossy tape over the QR box. QRs use `errorCorrectionLevel: 'H'` and `margin: 4`. Print the **A4 Rules Poster** from `/admin` → **Print Studio**.
6. **Live Checkpoint Kiosk Stations (Optional):**
   - Sign a spare tablet/phone into `/marshal` or `/admin`, open `/kiosk/[checkpointId]` from **Print Studio → Checkpoint Posters**, and keep it plugged in under shade. Rotating HMAC QR + 4-char PIN auto-refresh every 5 minutes (1 grace window).
7. **Optional Firebase App Check Rollout:**
   - Register reCAPTCHA v3 in Firebase Console → App Check, set `NEXT_PUBLIC_RECAPTCHA_SITE_KEY`, monitor in **Monitor** mode first, then flip `ENABLE_APP_CHECK="true"` and `NEXT_PUBLIC_ENABLE_APP_CHECK="true"`.

---

## 8. Live GPS Radar, Wave Reveal & Red Zone Setup

1. **Campus Calibration (Required Before Fest):**
   - Stand at SKIT Jaipur Main Ground, open `/admin` → **Zones & GPS**, and click **Use My GPS** (or paste exact `lat, lng` from Google Maps). The uncalibrated banner clears once saved.
2. **Draw Campus Zones & Export Backup:**
   - Click the dark Leaflet map to add vertices for `RED_ZONE`, `PLAY_BOUNDARY`, and `SAFE_ZONE` polygons. Optionally link a polygon to a `sector` — flipping that sector to `LOCKED` automatically enforces it as a Red Zone! Click **Export GeoJSON** to keep a reusable backup.
3. **Firebase Quota Math (Spark Free Tier = 20,000 writes/day):**

   | Preset | Interval | Writes / Player (4h) | 100 Players (4h) | Recommended Plan |
   | --- | --- | --- | --- | --- |
   | `SPARK_SAVER_60S` (default) | 60s | 240 | 24,000 (use shorter 3h window or ~75 players for Spark) | Spark / Blaze |
   | `BALANCED_20S` | 20s | 720 | 72,000 (~₹5–10 total on Blaze) | Blaze |
   | `FINALE_8S` | 8s | 1,800 (only ~15m finale ≈ 112/player) | Minimal during Finale 1v1 | Blaze / Finale |

   *(Live write projections appear right inside `/admin` → **Zones & GPS**.)*
4. **Post-Event GPS Privacy Purge:**
   - Immediately after Pravah 2027 ends, open `/admin` → **Zones & GPS** and click **Purge All GPS Data** (double-confirm). This deletes every document in `player_locations` and `reveal_snapshots`.

---

## 9. Spoiler-Safe MC / Caster View (`/admin/cast`) & PA Soundboard

BLACKOUT includes a dedicated, least-privilege broadcast console for the outdoor fest host so they never need the Admin password or raw GPS access.

### Generating `CASTER_PIN_HASH`
Store a SHA-256 hash of your booth PIN in Vercel Environment Variables (`CASTER_PIN_HASH`) instead of plaintext:

```bash
node -e "console.log(require('crypto').createHash('sha256').update('YOUR_6_DIGIT_PIN').digest('hex'))"
```

*(For local development only, you can use `CASTER_PIN="9021"` in `.env.local`.)*

### PA Speaker & Booth Safety Setup
1. Connect the MC laptop/tablet headphone jack (or Bluetooth receiver) to an **aux/line-in channel** on the PA mixer — start with mixer fader at `0`.
2. Open `/admin/cast`, unlock with the Caster PIN, and tap **TAP TO ENABLE AUDIO** once (unlocks browser Web Audio API + DynamicsCompressor limiter).
3. Test **Wave Horn** at low gain and raise the mixer slowly so it punches without clipping.
4. Keep **Auto-Fire SFX** `OFF` during rehearsals; toggle `ON` only once the booth crew agrees on volume.
5. **Anti-Spoiler Guarantees:** `/admin/cast` never receives coordinates, target links, `playerId`, or `BLK-XXX` callsigns mid-game. Sector names are suppressed below `minPlayersInSectorForCallout` (default `3`), dark-phase proximity cues are suppressed by default, and low-density sectors mask counts as `< 2`.

---

## 10. Digital-Only `MY PASS` QR, `INTERMISSION` Mode & Round 2 Reshuffle

1. **Optional `PASS_DESK_PIN_HASH` (Least-Privilege Scanner Role):**
   ```bash
   node -e "console.log(require('crypto').createHash('sha256').update('YOUR_DESK_PIN').digest('hex'))"
   ```
   Set `PASS_DESK_PIN_HASH` in Vercel Environment Variables if you want dedicated food/door volunteers to sign in at `/marshal/passes` without Marshal or Admin privileges. If omitted, `/marshal/passes` still works for signed-in Marshals and Admins.
2. **Backfill Pre-Existing Roster Players:**
   Open `/admin` → **Passes & Rations** → click **Backfill Missing Pass Tokens** (idempotent). New imports, late joins, and demo seeds generate `passToken` automatically.
3. **Never Print Pass QRs:** `BLK:PASS:` tokens live exclusively inside `/play` → **MY PASS** — never on A5 back bibs or Pocket Claim Slips.
4. **Intermission & Round 2 Flow:** Open `/admin` → **Overview** → **Enter Intermission (R1 → Break)** → optionally **Reshuffle Fresh Round 2 Loop** (in `TARGET_LOOP` mode) or **Prep Round 2 Fresh Scatter** (in `FREE_FOR_ALL` mode) → **Start Round 2 Dispatch** when Gyanmandir doors open.

---

## 11. Free-For-All Photo-Tag & 1–2s Review Desk (`/marshal/reviews`)

1. **Optional `REVIEWER_PIN_HASH` (Least-Privilege Photo Reviewer Role):**
   ```bash
   node -e "console.log(require('crypto').createHash('sha256').update('YOUR_REVIEWER_PIN').digest('hex'))"
   ```
   Set `REVIEWER_PIN_HASH` in Vercel Environment Variables to let dedicated photo verification volunteers sign in at `/marshal/reviews` without Admin/Marshal privileges.
2. **Keyboard Shortcuts on Review Desk:**
   `A` Approve • `R` Reject (`1–4` quick reasons) • `E` Escalate • `D` DQ (Admin) • `Z` 2× Zoom • `J`/`K` Next/Prev.
3. **Dual-Sided Numbered Bibs:** Print under `/admin` → **Print Studio** → **1. Dual Numbered Bibs (Front + Back)** on matte 250–300 GSM cardstock (zero QR, zero `claimCode`).
4. **Post-Event Privacy Purge:** Call `POST /api/admin/photo-tags/purge-evidence` (Admin) after Pravah 2027 ends to delete raw image blobs while preserving metadata and audit logs.

---

## 10. Calibration Blitz — Clock-Synced Audio, Haptics & Pre-Roll

Before starting `OPEN_HUNT` on the lawn:
1. Have all players open `/play` during `HEAD_START`, tap the **Sound/Haptics** button (or `Enable Sound / Haptics & Sync Test` chip), pick `Haptics` (stealth default) or `Sound+` (`Earbud Stealth 35%`), and tap **Test Pulse & Sync Clock**.
2. On the PA mixer, unmute **either** `/display` (`STAGE AUDIO: LIVE`) **or** `/admin/cast` (`Auto-Fire SFX: ON`) — **never both** on the same mixer to avoid echo.
3. From `/admin` → **Demo Mode** (or **Waves** with `Pre-Roll Sync: 3s`), launch a **30s Manhunt Wave**. Every device runs median-of-3 `/api/health/time` sync so the `3-2-1` pre-roll sonar, opening horn, final 10s accelerating ticks (`1 Hz → 2 Hz`), and `SIGNAL DARK` sub-drop hit together. Target GPS stays hidden until `startsAtMs`.
4. **Post-Event Privacy Purge:** After Pravah 2027 concludes, open `/admin` → **Compliance** and click **Purge All Photos** (double-confirm) to permanently remove all `compliance_evidence` blobs while keeping anonymized audit records.
