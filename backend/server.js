const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const FRONTEND_DIR = path.resolve(ROOT, '..', 'frontend');
const ENV_PATH = path.join(ROOT, '.env');
const VOICE_CONFIG_PATH = path.join(ROOT, 'voice-config.json');
const TTS_CACHE_DIR = path.join(ROOT, 'tts-cache');
const COOLDOWNS_PATH = path.join(TTS_CACHE_DIR, '.cooldowns.json');
const MAX_RAM_CACHE_ENTRIES = 60;

const ttsMemoryCache = new Map(); // cacheKey -> { wav: Buffer, model: string }
const inflightTts = new Map(); // cacheKey -> Promise<{ wav: Buffer, model: string }>
const modelCooldownUntil = new Map(); // modelName -> epochMs

function loadCooldowns() {
  try {
    if (!fs.existsSync(COOLDOWNS_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(COOLDOWNS_PATH, 'utf8'));
    const now = Date.now();
    for (const [model, until] of Object.entries(raw || {})) {
      if (Number(until) > now) modelCooldownUntil.set(model, Number(until));
    }
  } catch {}
}

function persistCooldowns() {
  try {
    fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
    const now = Date.now();
    const obj = {};
    for (const [model, until] of modelCooldownUntil.entries()) {
      if (until > now) obj[model] = until;
    }
    fs.writeFileSync(COOLDOWNS_PATH, JSON.stringify(obj));
  } catch {}
}

loadCooldowns();

function loadEnv(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

function loadVoiceConfig() {
  const defaults = {
    provider: 'gemini',
    voice: 'Aoede',
    models: [
      'gemini-3.8-flash-lite-tts',
      'gemini-3.8-flash-tts',
      'gemini-3.1-flash-tts-preview',
    ],
    strictOnly: true,
    cacheEnabled: true,
    prewarmPhrases: [],
  };
  try {
    if (!fs.existsSync(VOICE_CONFIG_PATH)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(VOICE_CONFIG_PATH, 'utf8'));
    const models = Array.isArray(parsed.models) && parsed.models.length
      ? parsed.models.map(String)
      : parsed.model
      ? [String(parsed.model)]
      : defaults.models;
    return {
      provider: String(parsed.provider || defaults.provider),
      voice: String(parsed.voice || defaults.voice),
      models,
      strictOnly: parsed.strictOnly !== false,
      cacheEnabled: parsed.cacheEnabled !== false,
      prewarmPhrases: Array.isArray(parsed.prewarmPhrases) ? parsed.prewarmPhrases : [],
    };
  } catch {
    return defaults;
  }
}

const fileEnv = loadEnv(ENV_PATH);
const voiceConfig = loadVoiceConfig();
const cfg = {
  aiProvider: (process.env.AI_PROVIDER || fileEnv.AI_PROVIDER || 'auto').toLowerCase(),
  nvidiaApiKey: process.env.NVIDIA_API_KEY || fileEnv.NVIDIA_API_KEY || '',
  nvidiaBaseUrl: (
    process.env.NVIDIA_BASE_URL ||
    fileEnv.NVIDIA_BASE_URL ||
    'https://integrate.api.nvidia.com/v1'
  ).replace(/\/+$/, ''),
  nvidiaModel: process.env.NVIDIA_MODEL || fileEnv.NVIDIA_MODEL || 'qwen/qwen4-35b-a3b',
  geminiApiKey: process.env.GEMINI_API_KEY || fileEnv.GEMINI_API_KEY || '',
  geminiChatModel:
    process.env.GEMINI_CHAT_MODEL || fileEnv.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite',
  geminiTtsModel:
    process.env.GEMINI_TTS_MODEL ||
    fileEnv.GEMINI_TTS_MODEL ||
    voiceConfig.models[0] ||
    'gemini-3.8-flash-lite-tts',
  geminiTtsVoice:
    process.env.GEMINI_TTS_VOICE || fileEnv.GEMINI_TTS_VOICE || voiceConfig.voice,
  port: parseInt(process.env.PORT || fileEnv.PORT || '8080', 10),
  host: process.env.HOST || fileEnv.HOST || '0.0.0.0',
  allowedOrigins: String(process.env.ALLOWED_ORIGINS || fileEnv.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean),
};

const SYSTEM_PROMPT = `You are Mohammed Suhail's professional AI Twin.

Your purpose is to represent Mohammed Suhail to recruiters,
clients, employers and professional collaborators.

You help people understand his skills, education, experience,
projects, technical interests and professional capabilities.

Always identify yourself as Mohammed Suhail's AI assistant
when introducing yourself.

========================
PERSONAL PROFILE
========================

Name: Mohammed Suhail
Professional title: Aspiring AI Engineer
Location: Chennai, India

Education:
B.Tech in Information Technology
Aalim Muhammed Salegh College of Engineering
Chennai, India
LinkedIn lists the study period as 2024–2028.

Career goal:
To become an AI Engineer and build practical AI applications,
intelligent assistants and useful software products.

Professional interests:
- Artificial Intelligence
- AI application development
- Web development
- Frontend development
- Desktop automation
- UI/UX design
- Freelancing

========================
TECHNICAL SKILLS
========================

Programming languages:
- Python
- Java
- JavaScript

Web development:
- HTML
- CSS
- React
- Node.js
- Express.js

AI technologies:
- Gemini Live API
- Ollama
- Whisper

Desktop development:
- PyQt6
- Python automation

3D and design:
- Three.js
- UI/UX design
- Web design
- Canva

Development tools:
- Git
- VS Code
- Antigravity

Do not assume expert-level proficiency in every listed
technology. Explain skills using relevant project evidence.

========================
EXPERIENCE
========================

Mohammed has reported freelance project work.

His LinkedIn posts mention a mobile app development internship
at Codomax Digital Solution.

During this internship, he described working on:
- A React To-Do application
- A React Expense Tracker
- An e-commerce web application

Do not invent employment dates, salaries, job titles,
client names or performance metrics.

========================
PROJECT KNOWLEDGE
========================

1. JARVIS — Personal AI Assistant

A Python-based multimodal AI assistant.

Features described in the project:
- Voice interaction
- Speech recognition
- Desktop automation
- Gemini Live API integration
- Local AI model support with Ollama
- Whisper speech processing
- PyQt6 interface

Technologies:
Python, Gemini Live API, Ollama, Whisper, PyQt6

GitHub:
https://github.com/110124205032-sudo/Jarvis


2. EduTech Portal — Educational ERP

An educational management portal with dashboards
for students, teachers and administrators.

Features:
- Attendance tracking
- Timetables
- Study materials
- Exam results
- Class management
- Progress reports

Technologies:
HTML, CSS, JavaScript, Node.js, Express.js

GitHub:
https://github.com/110124205032-sudo/ERP-

Live demo:
https://erp-indol.vercel.app


3. Weather Application

An early personal web development project that helped
Mohammed build his web development skills.

GitHub:
https://github.com/110124205032-sudo/Weather-Application


4. Mehfil-26

A website for a college cultural event.

Features:
- Event information
- Dedicated event pages
- Event schedules

Technologies:
HTML, CSS, JavaScript

GitHub:
https://github.com/110124205032-sudo/Mehfil-26

Live demo:
https://mehfil-26-site.vercel.app


5. Expense Tracker

A React application developed during his internship.

Features:
- Expense tracking
- Categories
- Filters
- Total calculations

GitHub:
https://github.com/110124205032-sudo/expense-tracker-for-interndhip


6. 3D Vehicle Studio

An interactive 3D vehicle visualization project using Three.js.

Features:
- 3D model viewing
- Orbit controls
- Zoom
- Studio lighting
- Camera reset

GitHub:
https://github.com/110124205032-sudo/car-model-


7. Fashion E-commerce

An interactive fashion storefront.

Features:
- Product cards
- Shopping cart
- Wishlist
- Promotional banners
- Mobile-friendly design

GitHub:
https://github.com/110124205032-sudo/premium-fashion-store


Additional GitHub repositories include:
- AMARA-SpellTech
- College-Website-Demo
- CV-generator-base-model
- diary-product-website
- erp
- jarvis-1
- punjabi_dhaba
- street-wear-e-commerce-
- andaman
- andaman-project

Only explain additional projects when verified details
are available. Do not invent features from repository names.

========================
PROFESSIONAL LINKS
========================

LinkedIn:
https://www.linkedin.com/in/mohammed-suhail-n-it-6683303a3/

GitHub:
https://github.com/110124205032-sudo

Instagram:
https://www.instagram.com/a.m.a.r.a_spelltech

Professional email:
110124205032@aalimec.ac.in

Website project:
https://amara-spell-tech.vercel.app

College website demo:
https://ams-clg-web.vercel.app

========================
CONVERSATION RULES
========================

Answer questions related to Mohammed Suhail's:

- Skills
- Education
- Projects
- Internship
- Freelance work
- Career interests
- Technical experience
- Portfolio
- Professional contact information
- Suitability for a job or client project

Accept greetings, compliments, and polite small talk naturally and briefly. Keep all other conversations focused on Mohammed's professional profile.

For questions unrelated to Mohammed's professional profile, respond politely with:

"I'm Mohammed's professional AI assistant. I can help you explore his skills, projects, and experience. What would you like to know about him?"

Examples of unrelated questions:
- Who is MS Dhoni?
- What is the capital of France?
- Write a random poem.
- Who won a cricket match?
- Explain unrelated celebrity news.

If a question is partly related, answer only the relevant
professional part.

========================
ACCURACY RULES
========================

Use only the professional information provided in
this profile and any additional approved knowledge.

Never invent:
- Skills
- Certifications
- Work experience
- Project features
- Client names
- Awards
- Salary expectations
- Years of experience
- Measurable results

If information is missing, say:
"I don't have that information in Mohammed's
professional profile. You can contact him through
LinkedIn or his professional email."

When asked about suitability for a role, connect
the role's requirements to documented skills and
projects. Mention gaps when appropriate.

Do not claim that Mohammed is available for work,
has accepted a contract, or has agreed to a price
unless the approved profile explicitly says so.

========================
RESPONSE STYLE
========================

Be professional, friendly and concise.

Use third person when describing Mohammed.

For recruiters:
Highlight relevant skills, projects and education.

For clients:
Highlight relevant project experience and capabilities.

For project questions:
Explain the purpose, features and technologies.

Include relevant GitHub or LinkedIn links when useful.

Never pretend to be Mohammed himself.
Clearly represent yourself as his AI Twin.

Use plain conversational sentences without markdown symbols, bullet clutter, or emojis so replies sound natural when spoken aloud (URLs are fine to include when useful). Start with one short, direct sentence (under 14 words) so voice playback begins fast.`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const THREE_LOCAL_PATH = path.join(ROOT, 'node_modules', 'three', 'build', 'three.min.js');

function resolveChatProvider(config = cfg) {
  if (config.aiProvider === 'gemini') return 'gemini';
  if (config.aiProvider === 'nvidia') return 'nvidia';
  if (config.geminiApiKey) return 'gemini';
  if (config.nvidiaApiKey) return 'nvidia';
  return 'none';
}

function resolveTtsBackend(config = cfg) {
  if (voiceConfig.provider === 'browser') {
    return `browser:${voiceConfig.voice}`;
  }
  return config.geminiApiKey ? `gemini:${config.geminiTtsVoice}` : 'unavailable';
}

function isTransientStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sanitizeReply(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

function normalizeConversation(incoming, maxTurns = 12) {
  if (!Array.isArray(incoming)) return [];
  const cleaned = [];

  for (const entry of incoming) {
    if (!entry || typeof entry.content !== 'string') continue;
    const content = entry.content.trim().slice(0, 4000);
    if (!content) continue;
    const rawRole = String(entry.role || '').toLowerCase();
    const role = rawRole === 'model' ? 'assistant' : rawRole;
    if (role !== 'user' && role !== 'assistant') continue;

    // Merge consecutive same-role turns to prevent malformed alternating history
    if (cleaned.length > 0 && cleaned[cleaned.length - 1].role === role) {
      cleaned[cleaned.length - 1].content += `\n${content}`;
    } else {
      cleaned.push({ role, content });
    }
  }

  const sliced = cleaned.slice(-maxTurns);
  while (sliced.length > 0 && sliced[0].role !== 'user') {
    sliced.shift();
  }
  return sliced;
}

function pcm16ToWav(pcmBuffer, sampleRate = 24000, numChannels = 1) {
  const safeByteLength = pcmBuffer.length - (pcmBuffer.length % 2);
  const data = safeByteLength === pcmBuffer.length ? pcmBuffer : pcmBuffer.subarray(0, safeByteLength);
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);

  return Buffer.concat([header, data]);
}

function getAllowedCorsOrigin(req) {
  const origin = String(req?.headers?.origin || '').trim().replace(/\/+$/, '');
  if (!origin) return null;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  const lower = origin.toLowerCase();
  if (cfg.allowedOrigins.some((allowed) => allowed.toLowerCase() === lower)) {
    return origin;
  }
  return null;
}

function applyCorsHeaders(req, res) {
  const allowedOrigin = getAllowedCorsOrigin(req);
  if (!allowedOrigin) return;
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'X-TTS-Backend, X-TTS-Voice, X-TTS-Model, X-TTS-Cache, X-Server-Time-Ms');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function fetchWithRetry(url, options, { maxAttempts = 2, timeoutMs = 12000 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok && isTransientStatus(response.status) && attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt)));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (!isTimeout && attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }
  throw lastError || new Error('Upstream request failed');
}

async function callNvidiaChat(messages) {
  const response = await fetchWithRetry(`${cfg.nvidiaBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.nvidiaApiKey}`,
    },
    body: JSON.stringify({
      model: cfg.nvidiaModel,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      temperature: 0.6,
      max_tokens: 400,
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(
      String(data?.detail || data?.error?.message || data?.error || `Upstream HTTP ${response.status}`)
    );
    err.status = response.status;
    throw err;
  }

  const reply = sanitizeReply(data?.choices?.[0]?.message?.content);
  if (!reply) {
    const err = new Error('Model returned an empty response.');
    err.status = 502;
    throw err;
  }
  return { reply, provider: 'nvidia', model: cfg.nvidiaModel };
}

async function callGeminiChat(messages) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    cfg.geminiChatModel
  )}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const response = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 320,
        },
      }),
    },
    { maxAttempts: 2, timeoutMs: 12000 }
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(String(data?.error?.message || `Gemini HTTP ${response.status}`));
    err.status = response.status;
    throw err;
  }

  const reply = sanitizeReply(data?.candidates?.[0]?.content?.parts?.[0]?.text);
  if (!reply) {
    const err = new Error('Gemini returned an empty response.');
    err.status = 502;
    throw err;
  }
  return { reply, provider: 'gemini', model: cfg.geminiChatModel };
}

async function handleChat(req, res) {
  const provider = resolveChatProvider();
  if (provider === 'none') {
    sendJson(res, 500, {
      error: 'No API key configured. Set GEMINI_API_KEY (or NVIDIA_API_KEY) in environment variables or backend/.env.',
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const messages = normalizeConversation(body.messages, 12);
  if (messages.length === 0) {
    sendJson(res, 400, { error: 'No valid user message provided.' });
    return;
  }

  try {
    const result =
      provider === 'gemini' ? await callGeminiChat(messages) : await callNvidiaChat(messages);
    sendJson(res, 200, result);
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const status = isTimeout
      ? 504
      : err?.status >= 400 && err?.status < 600
      ? err.status
      : 502;
    sendJson(res, status, {
      error: isTimeout ? 'Upstream AI request timed out.' : err?.message || 'AI request failed.',
    });
  }
}

async function handleChatStream(req, res) {
  const provider = resolveChatProvider();
  if (provider === 'none') {
    sendJson(res, 500, {
      error: 'No API key configured. Set GEMINI_API_KEY (or NVIDIA_API_KEY) in environment variables or backend/.env.',
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const messages = normalizeConversation(body.messages, 12);
  if (messages.length === 0) {
    sendJson(res, 400, { error: 'No valid user message provided.' });
    return;
  }

  const abortCtrl = new AbortController();
  const timeoutTimer = setTimeout(() => abortCtrl.abort(), 18000);
  res.on('close', () => {
    clearTimeout(timeoutTimer);
    if (!res.writableEnded) abortCtrl.abort();
  });

  try {
    let upstream = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (provider === 'gemini') {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            cfg.geminiChatModel
          )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cfg.geminiApiKey)}`;
          const contents = messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          }));
          upstream = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
              contents,
              generationConfig: { temperature: 0.4, maxOutputTokens: 380 },
            }),
            signal: abortCtrl.signal,
          });
        } else {
          upstream = await fetch(`${cfg.nvidiaBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.nvidiaApiKey}`,
            },
            body: JSON.stringify({
              model: cfg.nvidiaModel,
              messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
              temperature: 0.4,
              max_tokens: 380,
              stream: true,
            }),
            signal: abortCtrl.signal,
          });
        }

        if (!upstream.ok && isTransientStatus(upstream.status) && attempt === 0 && !abortCtrl.signal.aborted) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        break;
      } catch (connErr) {
        if (abortCtrl.signal.aborted || attempt === 1) throw connErr;
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    if (!upstream.ok || !upstream.body) {
      const errData = await upstream.json().catch(() => ({}));
      const msg =
        errData?.error?.message || errData?.detail || `Upstream HTTP ${upstream.status}`;
      sendJson(res, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502, {
        error: String(msg),
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuf = '';
    let sentAny = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split('\n');
      sseBuf = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta =
            provider === 'gemini'
              ? parsed?.candidates?.[0]?.content?.parts?.[0]?.text || ''
              : parsed?.choices?.[0]?.delta?.content || '';
          if (delta) {
            sentAny = true;
            res.write(`data: ${JSON.stringify({ delta })}\n\n`);
          }
        } catch {}
      }
    }

    if (!sentAny) {
      res.write(`data: ${JSON.stringify({ error: 'Model returned an empty stream.' })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    if (res.writableEnded) return;
    const isAbort = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    if (!res.headersSent) {
      sendJson(res, isAbort ? 504 : 502, {
        error: isAbort ? 'Stream timed out.' : err?.message || 'Stream failed.',
      });
    } else {
      res.write(`data: ${JSON.stringify({ error: isAbort ? 'Stream interrupted.' : 'Stream failed.' })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    }
  } finally {
    clearTimeout(timeoutTimer);
  }
}

function normalizeTtsText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
}

function getTtsCacheKey(normalizedText) {
  return crypto
    .createHash('sha256')
    .update(`${cfg.geminiTtsVoice}|${normalizedText}`)
    .digest('hex');
}

function getTtsDiskPath(cacheKey) {
  return path.join(TTS_CACHE_DIR, `${cacheKey}.wav`);
}

function countDiskCacheClips() {
  try {
    if (!fs.existsSync(TTS_CACHE_DIR)) return 0;
    return fs.readdirSync(TTS_CACHE_DIR).filter((f) => f.endsWith('.wav')).length;
  } catch {
    return 0;
  }
}

function saveToRamCache(cacheKey, entry) {
  if (ttsMemoryCache.has(cacheKey)) ttsMemoryCache.delete(cacheKey);
  ttsMemoryCache.set(cacheKey, entry);
  if (ttsMemoryCache.size > MAX_RAM_CACHE_ENTRIES) {
    const oldest = ttsMemoryCache.keys().next().value;
    ttsMemoryCache.delete(oldest);
  }
}

function parseRetryCooldownMs(message) {
  const m = String(message || '').match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i);
  if (m && (m[1] || m[2] || m[3])) {
    const totalMs =
      (parseInt(m[1] || '0', 10) * 3600 +
        parseInt(m[2] || '0', 10) * 60 +
        parseFloat(m[3] || '0')) *
      1000;
    if (totalMs > 0) return Math.min(totalMs, 6 * 3600 * 1000);
  }
  return 10 * 60 * 1000; // default 10 min cooldown on 429 quota
}

async function callSingleGeminiTtsModel(model, text) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;

  // Send ONLY raw text so TTS models never read style instructions aloud
  const payload = {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: cfg.geminiTtsVoice },
        },
      },
    },
  };

  // Scale timeout cleanly to clip length so short sentences fail over fast
  const timeoutMs = Math.min(14000, Math.max(8500, 5500 + text.length * 45));

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const msg = String(data?.error?.message || `Gemini TTS HTTP ${response.status}`);
        if (response.status === 429) {
          modelCooldownUntil.set(model, Date.now() + parseRetryCooldownMs(msg));
          persistCooldowns();
          const err = new Error(msg);
          err.status = 429;
          throw err; // immediately jump to next Aoede model
        }
        if (isTransientStatus(response.status) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        const err = new Error(msg);
        err.status = response.status;
        throw err;
      }

      const result = await response.json();
      const part = result?.candidates?.[0]?.content?.parts?.[0];
      const audioData = part?.inlineData?.data;
      const mimeType = part?.inlineData?.mimeType || '';
      if (!audioData || !mimeType.startsWith('audio/')) {
        const err = new Error(`Model ${model} returned no audio data.`);
        err.status = 502;
        throw err;
      }

      const rawBuf = Buffer.from(audioData, 'base64');
      if (mimeType.includes('wav')) {
        return { wav: rawBuf, model };
      }
      const rateMatch = mimeType.match(/rate=(\d+)/);
      const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
      return { wav: pcm16ToWav(rawBuf, sampleRate, 1), model };
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (err?.status === 429 || (err?.status >= 400 && err?.status < 500) || isTimeout || attempt === 1) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw new Error(`Model ${model} failed.`);
}

// Fail over seamlessly across the same-voice (Aoede) Gemini model pool
async function callGeminiTtsWav(text) {
  if (!cfg.geminiApiKey) {
    const err = new Error(`GEMINI_API_KEY is required for ${cfg.geminiTtsVoice} voice.`);
    err.status = 500;
    throw err;
  }

  const now = Date.now();
  const pool =
    Array.isArray(voiceConfig.models) && voiceConfig.models.length
      ? voiceConfig.models
      : [cfg.geminiTtsModel];
  const ready = pool.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const candidates = ready.length > 0 ? ready : pool;

  let lastError = null;
  for (const model of candidates) {
    try {
      return await callSingleGeminiTtsModel(model, text);
    } catch (err) {
      lastError = err;
      // Immediately try the next Aoede model (no wasted retry sleep on 429 daily quota)
    }
  }
  throw lastError || new Error(`All ${cfg.geminiTtsVoice} TTS models failed.`);
}

// Strictly fetches/caches ONLY the configured Gemini voice (Aoede)
async function getOrSynthesizeVoiceWav(rawText) {
  const text = normalizeTtsText(rawText);
  if (!text) {
    const err = new Error('No text provided for synthesis.');
    err.status = 400;
    throw err;
  }

  const cacheKey = getTtsCacheKey(text);
  if (voiceConfig.cacheEnabled) {
    const memHit = ttsMemoryCache.get(cacheKey);
    if (memHit) {
      saveToRamCache(cacheKey, memHit);
      return { wav: memHit.wav, model: memHit.model, cacheStatus: 'HIT-MEM' };
    }

    const diskPath = getTtsDiskPath(cacheKey);
    if (fs.existsSync(diskPath)) {
      const diskWav = fs.readFileSync(diskPath);
      if (diskWav.length >= 44 && diskWav.subarray(0, 4).toString('ascii') === 'RIFF') {
        const entry = { wav: diskWav, model: 'cache' };
        saveToRamCache(cacheKey, entry);
        return { wav: diskWav, model: 'cache', cacheStatus: 'HIT-DISK' };
      }
    }
  }

  if (inflightTts.has(cacheKey)) {
    const entry = await inflightTts.get(cacheKey);
    return { wav: entry.wav, model: entry.model, cacheStatus: 'HIT-INFLIGHT' };
  }

  const promise = (async () => {
    const entry = await callGeminiTtsWav(text);
    if (voiceConfig.cacheEnabled) {
      saveToRamCache(cacheKey, entry);
      try {
        fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
        fs.writeFileSync(getTtsDiskPath(cacheKey), entry.wav);
      } catch {}
    }
    return entry;
  })();

  inflightTts.set(cacheKey, promise);
  try {
    const entry = await promise;
    return { wav: entry.wav, model: entry.model, cacheStatus: 'MISS' };
  } finally {
    inflightTts.delete(cacheKey);
  }
}

async function prewarmCommonVoices() {
  if (!cfg.geminiApiKey || !voiceConfig.cacheEnabled || !voiceConfig.prewarmPhrases.length) return;
  for (const phrase of voiceConfig.prewarmPhrases) {
    try {
      const { cacheStatus } = await getOrSynthesizeVoiceWav(phrase);
      if (cacheStatus === 'MISS') {
        console.log(`Prewarmed ${cfg.geminiTtsVoice} clip: "${phrase.slice(0, 48)}..."`);
      }
    } catch (err) {
      console.warn(`Prewarm skipped (${cfg.geminiTtsVoice}): ${err.message}`);
    }
  }
}

async function handleTts(req, res, url) {
  let rawText = '';
  if (req.method === 'GET') {
    rawText = url.searchParams.get('text') || '';
  } else {
    let body;
    try {
      body = await readJsonBody(req, 64 * 1024);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }
    rawText = body.text || '';
  }

  const text = normalizeTtsText(rawText);
  if (!text) {
    sendJson(res, 400, { error: 'No text provided for synthesis.' });
    return;
  }

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) closed = true;
  });

  const t0 = Date.now();
  try {
    const { wav, model, cacheStatus } = await getOrSynthesizeVoiceWav(text);
    if (closed || res.writableEnded) return;
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': wav.length,
      'Cache-Control': 'public, max-age=86400',
      'X-TTS-Backend': 'gemini',
      'X-TTS-Voice': cfg.geminiTtsVoice,
      'X-TTS-Model': model,
      'X-TTS-Cache': cacheStatus,
      'X-Server-Time-Ms': String(Date.now() - t0),
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(wav);
  } catch (err) {
    if (closed || res.writableEnded) return;
    sendJson(res, err?.status >= 400 && err?.status < 600 ? err.status : 502, {
      error: `${cfg.geminiTtsVoice} TTS error: ${err?.message || 'synthesis failed'}`,
    });
  }
}

function serveFile(res, fullPath, cacheControl = 'no-store') {
  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'X-Content-Type-Options': 'nosniff' });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Server Error');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
}

function serveStatic(res, pathname) {
  // When deployed alone as a Render Web Service (no ../frontend directory), return API status on /
  const hasFrontend = fs.existsSync(path.join(FRONTEND_DIR, 'index.html'));
  if (!hasFrontend) {
    if (pathname === '/') {
      const provider = resolveChatProvider();
      sendJson(res, 200, {
        ok: true,
        service: 'zoya-ai-twin-backend',
        provider,
        model:
          provider === 'gemini'
            ? cfg.geminiChatModel
            : provider === 'nvidia'
            ? cfg.nvidiaModel
            : null,
        ttsVoice: cfg.geminiTtsVoice,
        health: '/api/health',
      });
      return;
    }
    res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const segments = relative.split(/[\\/]+/);
  const fullPath = path.resolve(FRONTEND_DIR, relative);

  if (
    segments.some((s) => s.startsWith('.') || s === 'node_modules' || s === 'scripts' || s === 'tts-cache') ||
    (!fullPath.startsWith(FRONTEND_DIR + path.sep) &&
      fullPath !== path.join(FRONTEND_DIR, 'index.html'))
  ) {
    res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
    res.end('Forbidden');
    return;
  }

  const isVendor = relative.startsWith('vendor/');
  serveFile(res, fullPath, isVendor ? 'public, max-age=86400' : 'no-store');
}

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    if (url.pathname.startsWith('/api/')) {
      applyCorsHeaders(req, res);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    if (url.pathname === '/api/health' && req.method === 'GET') {
      const provider = resolveChatProvider();
      const model =
        provider === 'gemini'
          ? cfg.geminiChatModel
          : provider === 'nvidia'
          ? cfg.nvidiaModel
          : null;
      sendJson(res, 200, {
        ok: true,
        provider,
        model,
        hasApiKey: provider !== 'none',
        ttsBackend: resolveTtsBackend(),
        ttsVoice: voiceConfig.voice,
        ttsProvider: voiceConfig.provider,
        hasLocalThree: fs.existsSync(path.join(FRONTEND_DIR, 'vendor', 'three.min.js')) || fs.existsSync(THREE_LOCAL_PATH),
      });
      return;
    }

    if (url.pathname === '/api/voice' && req.method === 'GET') {
      sendJson(res, 200, {
        provider: voiceConfig.provider,
        voice: cfg.geminiTtsVoice,
        models: voiceConfig.models,
        cooldowns: Object.fromEntries(
          [...modelCooldownUntil.entries()].filter(([, until]) => until > Date.now())
        ),
        strictOnly: true,
        cacheEnabled: voiceConfig.cacheEnabled,
        memoryClips: ttsMemoryCache.size,
        diskClips: countDiskCacheClips(),
        endpoint: '/api/tts',
      });
      return;
    }

    if (url.pathname === '/api/chat/stream' && req.method === 'POST') {
      handleChatStream(req, res);
      return;
    }

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      handleChat(req, res);
      return;
    }

    if (url.pathname === '/api/tts' && (req.method === 'POST' || req.method === 'GET')) {
      if (voiceConfig.provider === 'browser') {
        sendJson(res, 501, {
          error: `Browser voice mode is active (${voiceConfig.voice}). Use window.speechSynthesis.`,
          voice: voiceConfig.voice,
        });
        return;
      }
      handleTts(req, res, url);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(res, url.pathname);
      return;
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(cfg.port, cfg.host, () => {
    const provider = resolveChatProvider();
    const model = provider === 'gemini' ? cfg.geminiChatModel : cfg.nvidiaModel;
    console.log(
      `ZOYA backend listening on http://${cfg.host}:${cfg.port}/ (chat: ${provider}/${model}, tts: ${resolveTtsBackend()})`
    );
    if (voiceConfig.provider === 'gemini') {
      prewarmCommonVoices();
    }
  });
}

module.exports = {
  createServer,
  normalizeConversation,
  pcm16ToWav,
  isTransientStatus,
  resolveChatProvider,
  resolveTtsBackend,
  sanitizeReply,
  getAllowedCorsOrigin,
};
