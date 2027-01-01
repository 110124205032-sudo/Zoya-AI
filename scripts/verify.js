const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  normalizeConversation,
  pcm16ToWav,
  isTransientStatus,
  sanitizeReply,
  getAllowedCorsOrigin,
} = require('../backend/server');

const BASE = process.env.ZOYA_TEST_URL || 'http://127.0.0.1:8080';
const ROOT = path.resolve(__dirname, '..');

function runUnitTests() {
  // 1. normalizeConversation merges consecutive same-role entries & trims leading assistant
  const norm = normalizeConversation([
    { role: 'model', content: 'orphan reply' },
    { role: 'user', content: 'hello' },
    { role: 'user', content: 'world' },
    { role: 'model', content: 'hi there' },
    { role: 'system', content: 'should be stripped' },
    { role: 'assistant', content: '   ' },
  ]);
  assert.deepStrictEqual(norm, [
    { role: 'user', content: 'hello\nworld' },
    { role: 'assistant', content: 'hi there' },
  ]);

  // 2. pcm16ToWav safely handles odd byte lengths (truncated payload)
  const oddBuf = Buffer.from([1, 0, 2, 0, 255]);
  const wav = pcm16ToWav(oddBuf, 24000, 1);
  assert.strictEqual(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.strictEqual(wav.length, 44 + 4);

  // 3. isTransientStatus retries only transient statuses
  assert.strictEqual(isTransientStatus(400), false);
  assert.strictEqual(isTransientStatus(401), false);
  assert.strictEqual(isTransientStatus(403), false);
  assert.strictEqual(isTransientStatus(404), false);
  assert.strictEqual(isTransientStatus(429), true);
  assert.strictEqual(isTransientStatus(500), true);
  assert.strictEqual(isTransientStatus(503), true);

  // 4. sanitizeReply strips reasoning blocks cleanly
  assert.strictEqual(sanitizeReply('<think>internal</think> Hello there.'), 'Hello there.');

  // 5. Loopback CORS allowed, unknown origin blocked
  assert.strictEqual(getAllowedCorsOrigin({ headers: { origin: 'http://127.0.0.1:5500' } }), 'http://127.0.0.1:5500');
  assert.strictEqual(getAllowedCorsOrigin({ headers: { origin: 'http://localhost:3000' } }), 'http://localhost:3000');
  assert.strictEqual(getAllowedCorsOrigin({ headers: { origin: 'https://evil.example' } }), null);

  // 6. Frontend is standalone & contains zero leaked API keys
  const html = fs.readFileSync(path.join(ROOT, 'frontend', 'index.html'), 'utf8');
  const cfgJs = fs.readFileSync(path.join(ROOT, 'frontend', 'config.js'), 'utf8');
  const vendorThree = path.join(ROOT, 'frontend', 'vendor', 'three.min.js');
  assert.ok(fs.existsSync(vendorThree), 'Missing frontend/vendor/three.min.js');
  assert.strictEqual(/nvapi-[A-Za-z0-9_-]+/.test(html + cfgJs), false, 'NVIDIA key leaked into frontend');
  assert.strictEqual(/AIza[A-Za-z0-9_-]+/.test(html + cfgJs), false, 'Gemini key leaked into frontend');
  assert.ok(html.includes('buildTimedTokens'), 'Missing word-weighted sync helper');
  assert.ok(html.includes('playSynchronizedBuffer'), 'Missing synchronized audio playback');
  assert.ok(html.includes('AI_TWIN_API_BASE'), 'Missing deployed API base config hook');
  assert.strictEqual(html.includes('window.speechSynthesis'), false, 'Browser speechSynthesis should not override Aoede');

  console.log('Unit tests passed.');
}

async function runHttpTests() {
  // Frontend served locally from backend/server.js
  const indexRes = await fetch(`${BASE}/`);
  assert.strictEqual(indexRes.status, 200);
  const indexHtml = await indexRes.text();
  assert.ok(indexHtml.includes('AI_TWIN_API_BASE'), 'Expected frontend/index.html');

  const cfgRes = await fetch(`${BASE}/config.js`);
  assert.strictEqual(cfgRes.status, 200);

  // Health check
  const healthRes = await fetch(`${BASE}/api/health`);
  assert.strictEqual(healthRes.status, 200);
  const health = await healthRes.json();
  assert.strictEqual(health.ok, true);
  assert.strictEqual(health.hasLocalThree, true);
  assert.strictEqual('nvidiaApiKey' in health, false);
  assert.strictEqual('geminiApiKey' in health, false);
  console.log('GET /api/health OK:', JSON.stringify(health));

  // Security: dotfiles/scripts blocked with 403; backend files unreachable (404)
  for (const p of ['/.env', '/.env.example', '/.gitignore', '/scripts/verify.js', '/tts-cache/']) {
    const r = await fetch(`${BASE}${p}`);
    assert.strictEqual(r.status, 403, `Expected 403 for ${p}, got ${r.status}`);
  }
  for (const p of ['/server.js', '/package.json', '/voice-config.json']) {
    const r = await fetch(`${BASE}${p}`);
    assert.ok(r.status === 403 || r.status === 404, `Expected 403/404 for ${p}, got ${r.status}`);
  }
  console.log('Security route isolation OK.');

  // Bundled Three.js served from frontend/vendor/three.min.js
  const threeRes = await fetch(`${BASE}/vendor/three.min.js`);
  assert.strictEqual(threeRes.status, 200);
  const threeText = await threeRes.text();
  assert.ok(threeText.includes('128') && threeText.length > 100000, 'Unexpected three.min.js payload');
  console.log(`GET /vendor/three.min.js OK (${threeText.length} bytes).`);

  // CORS preflight check for local dev
  const pre = await fetch(`${BASE}/api/chat/stream`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://127.0.0.1:5500',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
  assert.strictEqual(pre.status, 204);
  assert.strictEqual(pre.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5500');

  // Chat validation
  const badChat = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [] }),
  });
  assert.strictEqual(badChat.status, 400);

  // Live chat + SSE streaming check
  if (health.hasApiKey) {
    const chatRes = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Say hello in one short sentence.' }],
      }),
    });
    assert.strictEqual(chatRes.status, 200);
    const chat = await chatRes.json();
    assert.ok(typeof chat.reply === 'string' && chat.reply.length > 0);
    console.log(`POST /api/chat OK (${chat.provider}/${chat.model}): "${chat.reply}"`);

    const streamRes = await fetch(`${BASE}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Say hi in 3 words.' }],
      }),
    });
    assert.strictEqual(streamRes.status, 200);
    assert.ok((streamRes.headers.get('content-type') || '').includes('text/event-stream'));
    const rawSse = await streamRes.text();
    assert.ok(rawSse.includes('data: [DONE]'), 'Missing SSE DONE marker');
    const deltas = [...rawSse.matchAll(/data:\s*(\{.*\})/g)]
      .map((m) => JSON.parse(m[1]).delta || '')
      .join('')
      .trim();
    assert.ok(deltas.length > 0, 'Empty SSE stream text');
    console.log(`POST /api/chat/stream OK: "${deltas}"`);
  }

  // Voice config endpoint check
  const voiceRes = await fetch(`${BASE}/api/voice`);
  assert.strictEqual(voiceRes.status, 200);
  const voiceInfo = await voiceRes.json();
  assert.strictEqual(voiceInfo.provider, 'gemini');
  assert.strictEqual(voiceInfo.voice, 'Aoede');
  assert.ok(Array.isArray(voiceInfo.models) && voiceInfo.models.length >= 2);
  console.log('GET /api/voice OK:', JSON.stringify(voiceInfo));

  // TTS validation + Aoede WAV + cache hit check
  const badTts = await fetch(`${BASE}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.strictEqual(badTts.status, 400);

  if (health.ttsBackend !== 'unavailable') {
    const sample = "Hello, I am Mohammed Suhail's professional AI assistant.";
    const t0 = Date.now();
    const ttsRes = await fetch(`${BASE}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: sample }),
    });
    const firstMs = Date.now() - t0;
    assert.strictEqual(ttsRes.status, 200);
    assert.strictEqual(ttsRes.headers.get('x-tts-voice'), 'Aoede');
    const arr = Buffer.from(await ttsRes.arrayBuffer());
    assert.strictEqual(arr.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.strictEqual(arr.subarray(8, 12).toString('ascii'), 'WAVE');

    const t1 = Date.now();
    const ttsHit = await fetch(`${BASE}/api/tts?text=${encodeURIComponent(sample)}`);
    const hitMs = Date.now() - t1;
    assert.strictEqual(ttsHit.status, 200);
    assert.strictEqual(ttsHit.headers.get('x-tts-voice'), 'Aoede');
    assert.ok((ttsHit.headers.get('x-tts-cache') || '').startsWith('HIT'));
    console.log(
      `POST/GET /api/tts OK (voice=Aoede, model=${ttsRes.headers.get('x-tts-model')}, 1st=${firstMs}ms [${ttsRes.headers.get('x-tts-cache')}], 2nd=${hitMs}ms [${ttsHit.headers.get('x-tts-cache')}], ${arr.length} bytes).`
    );
  }
}

async function main() {
  runUnitTests();
  await runHttpTests();
  console.log('ALL VERIFICATION CHECKS PASSED.');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
