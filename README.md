# ZOYA — Mohammed Suhail's AI Twin

A simple, interactive AI website representing **Mohammed Suhail** (for recruiters, clients, and collaborators).
Visitors can **type or speak**, see streaming text replies, hear Gemini's **`Aoede`** voice, and watch a **glowing 3D orb** move with real audio.

The project is split into **`frontend/`** (Static Site) and **`backend/`** (Node.js Web Service) so it deploys cleanly on **Render**.

---

## 1. Project Folder Structure

```text
AI twin/
├── frontend/                  # Render Static Site
│   ├── index.html             # Website UI, chat, voice sync, and 3D orb
│   ├── config.js              # Backend URL for deployed Render site
│   └── vendor/
│       └── three.min.js       # Bundled Three.js r128 (no external CDN needed)
├── backend/                   # Render Web Service
│   ├── server.js              # Node.js API proxy (chat, SSE stream, Aoede TTS)
│   ├── voice-config.json      # Default Aoede multi-model pool settings
│   ├── package.json           # Render build & start commands
│   ├── .env.example           # Safe template of environment variables
│   ├── .env                   # Your local secret keys (NEVER uploaded to GitHub)
│   └── tts-cache/             # Auto-created cache for faster repeat Aoede clips
├── render.yaml                # Optional Render Blueprint for both services
├── package.json               # Local helper commands
└── scripts/                   # Syntax & end-to-end verification tests
```

---

## 2. How to Run Locally (3 Easy Steps)

1. Install local helper dependency (if needed):
   ```bash
   npm install
   ```
2. Add your API key inside **`backend/.env`** (copy `backend/.env.example` → `backend/.env`):
   ```env
   GEMINI_API_KEY=your_gemini_key_here
   ```
3. Start the app:
   ```bash
   npm start
   ```
4. Open **`http://127.0.0.1:8080/`** in Chrome or Edge.

*(When running locally, `backend/server.js` automatically serves `frontend/` too. You can also open `frontend/index.html` with VS Code Live Server on `:5500` — `frontend/config.js` leaves `AI_TWIN_API_BASE` empty locally so it auto-connects to `http://127.0.0.1:8080`.)*

---

## 3. Deploy on Render (Step-by-Step)

Push this project to GitHub first (make sure **`backend/.env`** is NOT committed — `.gitignore` already blocks it).

### Step A — Deploy the Backend (Render Web Service)
1. In Render Dashboard, click **New → Web Service** and connect your GitHub repo.
2. Enter these exact settings:
   - **Name:** `zoya-ai-twin-backend`
   - **Runtime:** `Node`
   - **Root Directory:** `backend`
   - **Build Command:** `npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
   - **Instance Type:** `Free` (or paid to avoid cold starts)
3. Under **Environment Variables**, add:
   - `GEMINI_API_KEY` = *(your Google Gemini API key)*
   - `AI_PROVIDER` = `auto`
   - `GEMINI_CHAT_MODEL` = `gemini-3.5-flash-lite`
   - `GEMINI_TTS_MODEL` = `gemini-3.8-flash-lite-tts`
   - `GEMINI_TTS_VOICE` = `Aoede`
   - `ALLOWED_ORIGINS` = *(leave blank for now; you'll paste your Static Site URL in Step C)*
   - *(Do **NOT** set `PORT` — Render sets `PORT` automatically and `backend/server.js` reads it and binds to `0.0.0.0`.)*
4. Click **Create Web Service** and copy your backend URL, e.g.:
   `https://zoya-ai-twin-backend.onrender.com`

### Step B — Deploy the Frontend (Render Static Site)
1. Open **`frontend/config.js`** and set your backend URL (no trailing slash):
   ```js
   window.AI_TWIN_API_BASE = 'https://zoya-ai-twin-backend.onrender.com';
   ```
2. Commit and push that change to GitHub.
3. In Render Dashboard, click **New → Static Site** and connect the same repo.
4. Enter these exact settings:
   - **Name:** `zoya-ai-twin`
   - **Root Directory:** `frontend`
   - **Build Command:** *(leave completely empty)*
   - **Publish Directory:** `.`
5. Click **Create Static Site** and copy your frontend URL, e.g.:
   `https://zoya-ai-twin.onrender.com`

### Step C — Allow Your Frontend in Backend CORS
1. Go back to **`zoya-ai-twin-backend`** → **Environment**.
2. Set **`ALLOWED_ORIGINS`** to your exact Static Site URL (no trailing slash):
   ```text
   https://zoya-ai-twin.onrender.com
   ```
3. Save changes (Render redeploys automatically). Open your Static Site URL and chat!

*(Alternative: this repo includes `render.yaml`, so you can also use **New → Blueprint** in Render and fill in `GEMINI_API_KEY` and `ALLOWED_ORIGINS` when prompted.)*

---

## 4. How the 3D Glowing Orb Is Created

The orb is **not a video or GIF** — it is drawn live in **`frontend/index.html`** with **Three.js** (`Points` + custom shaders) in **3 layers**:
1. **Main Shell:** **14,500 dots** (desktop) / **9,000 dots** (mobile) forming the dense ball.
2. **Outer Halo:** **5,800 dots** (desktop) / **3,600 dots** (mobile) floating outside for a misty edge.
3. **Inner Core Sparks:** **340 dots** (desktop) / **220 dots** (mobile) twinkling gently inside.

How it works:
- **Fibonacci Sphere (`buildFibonacciSpherePoints`)** spaces dots evenly using the golden angle (`Math.PI * (3 - Math.sqrt(5))`) instead of messy random clumps.
- **3D Noise Waves (`snoise`)** smoothly push dots in and out so it flows like living energy.
- **Fresnel Edge Glow** makes dots near the outer rim brighter and icier white, creating a 3D glass-like edge.
- **Additive Blending** adds overlapping dot light together for the cyan/teal glow.
- **5 Calm Moods:** `idle`, `typing`, `listening` (real mic volume), `thinking`, and `speaking` (real `Aoede` audio with motion reduced by **50%**).

### Build a similar orb yourself
1. Load Three.js (`three@0.128.0`) and create a `Scene`, `PerspectiveCamera`, and `WebGLRenderer({ alpha: true })`.
2. Loop with the golden angle to place points evenly on a sphere in `THREE.BufferGeometry`.
3. Use `THREE.ShaderMaterial` with `transparent: true`, `depthWrite: false`, `blending: THREE.AdditiveBlending`.
4. Displace dots gently with `sin()` or 3D noise, round them using `gl_PointCoord`, and brighten outer edges (Fresnel).
5. Rotate inside `requestAnimationFrame` and optionally pass Web Audio `AnalyserNode` loudness into the shader.

---

## 5. How Chat, Streaming & `Aoede` Voice Work

```text
Browser (frontend/) ──► Render Backend (backend/server.js) ──► Gemini API
                             │ (reads GEMINI_API_KEY from env)
                             ├─ POST /api/chat/stream  (fast live text tokens)
                             ├─ POST /api/chat         (non-stream fallback)
                             ├─ POST/GET /api/tts      (Aoede WAV + cache)
                             ├─ GET  /api/voice        (active voice pool)
                             └─ GET  /api/health       (Render health check)
```

- **Fast replies:** Text streams live as soon as the first token arrives (~1–2 s locally).
- **Early `Aoede` voice:** Uses a 2-chunk parallel-prefetched queue across a same-voice Gemini pool (`gemini-3.8-flash-lite-tts` → `gemini-3.8-flash-tts` → `gemini-3.1-flash-tts-preview`) with persistent `429` cooldowns and RAM/disk caching (`backend/tts-cache/`).
- **Text stays safe:** If `Aoede` voice fails or hits daily free-tier limits, text replies still display normally.
- **Real audio orb sync:** Audio plays through Web Audio `AnalyserNode` (combined RMS + vocal-band FFT energy) so the orb pulses and glows with the actual voice.

---

## 6. Controls & Shortcuts
- **Enter** — Send · **Shift + Enter** — New line · **Up Arrow** — Recall last message
- **Mic button** or **Hold Spacebar** *(when not typing/focused on a button)* — Speak
- **Tap the Orb** — Start listening, or interrupt while speaking/thinking
- **Escape** — Stop listening/speaking · **Drag the Orb** — Spin in 3D

---

## 7. Quick Checks & Troubleshooting
- **Run checks locally:** `npm run check` and `npm test`.
- **CORS error on Render:** Make sure `ALLOWED_ORIGINS` on the backend matches your exact Static Site URL (`https://...`, **no trailing slash**).
- **Frontend can't reach backend:** Make sure `window.AI_TWIN_API_BASE` in `frontend/config.js` matches your exact Web Service URL (**no trailing slash**) and redeploy the Static Site.
- **First request is slow on Render Free Tier:** Free Web Services sleep after inactivity and can take ~30–50 s to wake on the first visit. Subsequent replies are fast.
- **Microphone blocked:** Browsers only allow mic access over `https://` (Render gives HTTPS automatically) or `http://127.0.0.1` / `localhost`.
