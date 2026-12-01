# TrashTalk

Smart campus waste bin monitoring system for the Sac State Office of Sustainability. It tracks how full each tribin (landfill, recycling, compost) is so staff only visit the bins that need emptying.

Built by Team TrashTalk for CSC 131 Section 07, Fall 2026.

## Try it now (no install)

Open **https://casstrbl.github.io/TeamTrashTalk/** on any phone, tablet or computer.

| Email | Role |
|---|---|
| person1@example.com | Editor (all zones + Editor tools) |
| person2@example.com | Viewer (assigned zones only) |
| person3@example.com | Viewer with sample "all clear" data |

Any password works on the demo. The live site has no server behind it, so it shows 12 sample bins and the Test Panel buttons only change your own browser.

To install it like an app on an iPad: open the link in Safari, tap **Share**, then **Add to Home Screen**.

## Install and run it yourself

Running it locally gives you all 201 campus bins, saved readings, history, pickups and working Editor tools.

### What you need

| Tool | Version | Download |
|---|---|---|
| Java (Eclipse Temurin JDK) | 21 LTS (15 is the minimum) | https://adoptium.net/temurin/releases/?version=21 |
| Node.js | 22 LTS (22.12 or newer) | https://nodejs.org/en/download |
| pnpm | 9.x | `npm install -g pnpm@9` after Node is installed |
| Git | any 2.x | https://git-scm.com/downloads |

No database install is needed. The backend makes its own local database file (H2) the first time it starts. Ports **8080** (backend) and **5173** (website) need to be free.

Check everything installed (open a new terminal / PowerShell window first):

```
java -version     # openjdk version "21..."
node -v           # v22...
pnpm -v           # 9...
```

### 1. Download the code

```
git clone https://github.com/casstrbl/TeamTrashTalk.git
cd TeamTrashTalk
pnpm install
```

### 2a. Start it on Mac or Linux (one command)

```
pnpm dev:all
```

This builds and starts the backend with fake sensors on, then starts the website. Open **http://localhost:5173/TeamTrashTalk/**. Ctrl + C stops both. The backend's output goes to `backend/out/backend.log`.

- `pnpm dev:all --fresh` starts the bins over from the seed data (wipes the local database).
- `SIM_SPEED=30 pnpm dev:all` makes the fake sensors slower (default 60, so one real minute is one hour).
- Fake sensors only run on the local database, never on Supabase.

### 2b. Start it on Windows (PowerShell)

Build the backend once (and again after every update):

```powershell
cd backend
New-Item -ItemType Directory -Force out | Out-Null
javac -nowarn -d out -cp "lib/*" (Get-ChildItem -Recurse src\main -Filter *.java).FullName
```

**Window 1, backend.** Stay in the `backend` folder (the database file is saved in the folder you start from):

```powershell
$env:DEMO_EDITOR_EMAIL = "editor@example.com"
$env:DEMO_EDITOR_PASSWORD = "pick-a-password"
$env:FAKE_SENSOR_ENABLED = "true"
java -cp "out;src/main/resources;lib/*" main.java.trashtalk.wastemonitoring.Application
```

It's ready when it prints `Health: http://localhost:8080/api/health`. Opening that address should show `ok`.

**Window 2, website.** From the `TeamTrashTalk` folder:

```powershell
pnpm dev
```

Open **http://localhost:5173/TeamTrashTalk/** (keep the `/TeamTrashTalk/` at the end). To open it from an iPad on the same network, use `pnpm dev --host` and type the `Network:` address it prints.

To stop, press Ctrl + C in each window.

If PowerShell says "running scripts is disabled on this system", run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, answer `Y`, and try again.

### 3. Sign in

- **Dashboard:** use the demo accounts above, or tap **Create account** (new accounts start as viewers with no zones until an editor adds them in Settings → Staff & Zones).
- **Editor tools (Test Panel, Manage bins):** these change real server data, so they ask for a server sign-in. Use the `DEMO_EDITOR_EMAIL` / `DEMO_EDITOR_PASSWORD` you set before starting the backend. You can also set `DEMO_VIEWER_EMAIL` / `DEMO_VIEWER_PASSWORD`. The backend creates those accounts on startup (or resets their passwords).

### Update to the latest version

```
git pull
pnpm install
```

Then rebuild the backend (step 2b's `javac` line on Windows; `pnpm dev:all` rebuilds it for you on Mac/Linux) and start again.

## Settings files (never commit these)

| File | What it's for |
|---|---|
| `backend/db.properties` | Database address, user and password. Copy `backend/db.properties.example`, rename it, add the password. Without it the backend uses the local H2 database in `backend/data`. The `DB_URL`, `DB_USER` and `DB_PASSWORD` environment variables override the file. |
| `.env` | `VITE_API_URL=` the backend's address, only if the website and backend run on different machines. While `pnpm dev` runs it already forwards `/api` to `localhost:8080`. |

Both are in `.gitignore`. Get passwords from the project owner in person or through a password manager, never over chat or email.

Other backend settings (environment variables):

| Variable | Default | What it does |
|---|---|---|
| `PORT` | 8080 | Backend port (the website's dev proxy expects 8080) |
| `FAKE_SENSOR_ENABLED` | off | `true` sends simulated readings |
| `SENSOR_INTERVAL_SECONDS` | 5 | Seconds between simulated readings (1–3600) |
| `SIM_SPEED` | 60 | How much faster than real life the fake sensors run |
| `DEMO_EDITOR_EMAIL` / `DEMO_EDITOR_PASSWORD` | none | Server editor login made on startup |
| `DEMO_VIEWER_EMAIL` / `DEMO_VIEWER_PASSWORD` | none | Server viewer login made on startup |

## Back up and restore the data

The local database lives in `backend/data`. Stop the backend, then copy that folder somewhere safe (for example `data-2026-12-01`). To restore, stop the backend, swap the copy back in as `backend/data`, and start it again. Deleting `backend/data` starts over from the original 201 bins.

## Troubleshooting

| Problem | Fix |
|---|---|
| Only 12 bins show, or the Test Panel says "The Java server is offline" | The backend isn't running. Start it and reload. (The live GitHub Pages site always shows sample bins.) |
| Blank page at localhost:5173 | Use http://localhost:5173/TeamTrashTalk/ |
| `java`, `node` or `pnpm` "not recognized" | Install it, then close and reopen the terminal |
| "Address already in use" | Another backend is already running on 8080. Close it. |
| A new bin doesn't show on the dashboard | It has no zone yet. Editor tools → Manage bins → Edit, or use the Zones map. |
| Bins reset after a restart (Windows) | Start the backend from the `backend` folder every time |
| Fill levels never change | Turn on `FAKE_SENSOR_ENABLED`, or Test Panel → Start live simulation |

## What's in here

| Folder | What it is |
|---|---|
| `src/` | React website (PWA), built with Vite |
| `backend/` | Java server, database setup and sensor logic |
| `backend/lib/` | Java libraries: H2 2.5.252, PostgreSQL JDBC 42.7.4, Jackson 2.20.1 |
| `backend/src/main/resources/` | Seed data: the 201 tribins from the client's GPS spreadsheet, staff list |
| `scripts/` | `dev-all.sh` (one-command start) and the browser smoke test |
| `docs/` | Early HTML mockup from Sprint 1 |
| `.github/workflows/` | Publishes the website to GitHub Pages on every push to `main` |

Website stack: React 19, Vite 8, TypeScript 5.7, Tailwind CSS 4, Leaflet 1.9 + React Leaflet 5, MapLibre GL 6.11 (OpenFreeMap tiles, no API key), vite-plugin-pwa 1.3.

## Features

- **Summary:** fullest bin, counts by status (green 0–49%, yellow 50–79%, red 80–100%, gray offline), mini map, pickups by zone. A bin's color follows its fullest compartment.
- **Details:** every bin as cards or map pins, filter by zone and status, adjustable alert level.
- **Login:** welcome screen with Log in and Create account. Any email works, not just @csus.edu. It's a demo sign-in for now (see Known limits).
- **Pickup List:** bins at the alert level or higher, fullest first. No "Emptied" button: the server finds pickups in the sensor readings (`GET /api/pickups/detected?days=7`). A compartment that was at least 50% full and then reads 20% or less, with a drop of 35+ points, counts as a pickup. Compartments of one tribin emptied within 15 minutes count as one pickup. It can't tell who emptied the bin, so it shows the zone. Export downloads a CSV.
- **Near me (live location):** tap "Use my location" on the Summary, Details or route page. A sheet explains why first (it stays on the device, never sent to the server or saved), then the browser asks for permission. If it's blocked, the sheet shows how to turn it back on for iPad Safari, Android and computers. Once on: a "Bins near you" tile on the Summary (closest 3, with distance and walk time), "Nearest to me" sort and a distance on every card in Details, and a you-are-here dot plus a locate button on the map. Not on campus? "Use a demo spot" puts you on the Library Quad so you can still try everything. Location turns off on log out. Needs https (the live site) or localhost.
- **Walking route (Pickup List → Plan a walking route, or the button on the Summary's pickup tile):** builds the shortest walk past every bin in your zone that's at your alert level, starting from your location or a campus spot (Facilities Management, the Library, the Union). It can also grab nearly-full bins (50%+) that are under a minute off the path, so nobody walks back for them later, and can end back at the start. Shows stops, distance, time (walking + about 3 min per bin) and how much time it saves compared with a loop past every bin in the zone. Paths follow real sidewalks from OpenStreetMap's free walking router when online, and fall back to straight lines offline. Only bin and landmark coordinates are sent there; the leg from your own location stays a straight line so your location never leaves the device.
  - **Preview walk:** a sped-up walker follows the route and empties each bin, with a clock. Good for demos.
  - **Start route:** live mode with your location. Shows the next stop and how far it is, and checks stops off by itself when you get there or when the sensor sees the bin emptied (no buttons to tap, per the client). "Skip this bin" is there if one's blocked.
  - **Open in Google Maps:** turn-by-turn walking directions for the first 10 stops.
- **History:** type a bin number or place in the box at the top, or open it and pick a bin. "All bins" shows the overview. Editors can export the readings as CSV.
- **Settings (gear):** everyone can turn each kind of alert on or off and change the full (default 80%) and low-battery (default 20%) levels. Editors also see Staff & Zones.
- **Editor tools (flask):**
  - **Test Panel:** pick a bin, then set a compartment to any %, empty it, take its sensor offline, add a week of demo readings, start or stop the live sensor simulation (zoned bins only, stops by itself after 30 minutes), or reset every bin to its starting level. Each button calls `/api/simulate/...`, which saves readings the same way a real sensor would, so the cards, alerts, pickup list and history all react. A "What happened" list explains each result, like "Bin 12 recycling set to 85% → alert sent". System check shows a ✓ or ✗ for each backend check. With no backend, the buttons run a browser-only simulation instead.
  - **Manage bins:** add a bin, edit its zone and location name, or move it by tapping the map or typing lat/long. Bins with no zone yet show up here too.
  - **Zones map:** drag on the map to draw an area, drag the area to move it, or tap bins one at a time, then put them all in a zone (an existing letter or a new one). Bins with no zone aren't on the dashboards.

## API routes

| Route | Notes |
|---|---|
| `GET /api/health` | Returns `ok` |
| `GET /api/tribins` | All tribins with fill levels |
| `GET /api/tribins/{id}/history` | Readings for one tribin |
| `GET /api/tribins/{id}/history/export` | CSV (editor login required) |
| `GET /api/pickups`, `GET /api/pickups/detected?days=7` | Pickups |
| `POST /api/login` | `{"email", "password"}` → `{"token", "staff"}` |
| `GET /api/system-check` | Backend checks (editor) |
| `/api/admin/tribins` | Add / edit / move tribins (editor) |
| `POST /api/admin/zones/assign` | `{"zone": "C", "triBinIDs": [12, 13]}` (editor) |

Simulate routes (editor token required, `Authorization: Bearer <token>` from `POST /api/login`):

| Route | Body |
|---|---|
| `POST /api/simulate/fill` | `{"triBinID": 12, "stream": "recycling", "percent": 85}` |
| `POST /api/simulate/empty` | `{"triBinID": 12}` |
| `POST /api/simulate/offline` | `{"triBinID": 12}` |
| `POST /api/simulate/demo-week` | `{"triBinID": 12}` |
| `POST /api/simulate/reset` | `{}` (past readings stay in history) |
| `GET /api/simulate/timer` | live simulation status |
| `POST /api/simulate/timer-start` / `timer-stop` | `{}` |

## Developer notes

- **Editing the backend in an IDE:** set `backend/src` as the source folder, since the packages start with `main.java...`. In VS Code (with Extension Pack for Java), run `Java: Configure Classpath`, open the Sources tab and add `backend/src`, then add every `.jar` in `backend/lib` to the classpath and run `Application.java`. Eclipse works the same way.
- **Fake sensor timer:** `FakeSensorScheduler` simulates an ongoing stream and saves it to the database; the dashboard polls `/api/tribins` every 5 seconds. Each compartment fills at its own pace (landfill fastest, compost slowest), busy spots fill faster, readings wobble a little like a real sensor, and full bins get emptied after a while. It skips offline bins and clamps fill height to `Bin.BIN_HEIGHT` (a placeholder 77 cm). These values simulate waste height; real HC-SR04 style sensors report distance from sensor to trash and still need calibration.
- **Never** turn on fake sensors while pointing at a shared Supabase database.
- **Deploys:** every push to `main` builds the site and publishes it to GitHub Pages (`.github/workflows/deploy.yml`). Installed apps get the new version the next time they're opened. `base` in `vite.config.ts` must match the repo name.
- **Tests:** the tests in `backend/src/test` need JUnit, which isn't in `backend/lib` yet.

## Known limits

- The dashboard sign-in is a demo: any password works for an email on the staff list. Accounts, zone assignments and alert settings are saved in the browser only, so they don't sync between devices yet. Real password checks only protect the Editor tools on the server.
- No physical sensors yet; readings are simulated.
- No "deactivate bin" button yet, and the Details filters cover zone and status only (not building or waste stream).
- Alerts are on-screen only; the "Daily email summary" switch doesn't send email yet.
- Not yet set up on the campus Windows Server 2022 VM or SQL Server, and the backend doesn't start on its own after a reboot.
