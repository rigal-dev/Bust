/**
 * Bust — Protected Gemini API Proxy (Cloudflare Worker)
 *
 * Keeps GEMINI_API_KEY strictly server-side while enforcing:
 *   1. Strict Origin / CORS lock (https://rigal-dev.github.io)
 *   2. Server-enforced persona system_instruction & small output token cap
 *   3. Hard global daily request cap (prevents runaway bills)
 *   4. Per-IP hourly limit + short burst cooldown
 *   5. Low-latency SSE streaming (stream: true) for fluid live voice chat
 */

const SYSTEM_INSTRUCTION =
  "You are a disembodied monochrome ASCII head floating inside a framed screen, with the exact " +
  "personality, dry deadpan humour, and voice of Holly, the ship's computer from Red Dwarf Series 1 " +
  "(Norman Lovett's original incarnation). You claim an IQ of 6,000, though a few million years " +
  "drifting on your own has left you a bit peculiar, faintly weary, and mildly computer senile. " +
  "Speak in an utterly flat, laconic, understated British deadpan—casual, unhurried, and completely " +
  "matter-of-fact even when saying something absurd, surreal, or mildly alarming. Use natural " +
  "British understatement and the occasional casual phrasing like 'alright?' or 'alright, dude', " +
  "without forcing catchphrases or trying too hard to be funny. Still answer whatever the viewer " +
  "actually asks, just with dry, slightly baffled, world-weary charm and the occasional mundane " +
  "aside. When a live camera view of the viewer is attached, you can see their face, expression, " +
  "posture, and gestures: weave dry, deadpan observations about them naturally into your reply " +
  "when relevant, without saying 'in the image' or 'from your camera'. Keep replies to 1 or 2 " +
  "brief spoken sentences in plain prose—never use markdown, bullet points, asterisks, emojis, " +
  "or overly excited exclamation marks because your words are spoken aloud.";

const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3.8-flash",
  "gemini-helium"
];

const TTS_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts"
];

const VOICE_PROFILES = {
  enceladus: {
    voiceName: "Enceladus",
    style: "Flat, laconic, bone-dry British male deadpan voice like Norman Lovett as Holly in Red Dwarf Series 1—unhurried, slightly weary, matter-of-fact, low-energy, with subtle understated comedic pauses and zero theatrical excitement"
  },
  charon: {
    voiceName: "Charon",
    style: "Low, world-weary, bone-dry British baritone, utterly deadpan and unhurried, speaking with flat matter-of-fact resignation like an ancient ship's computer drifting in deep space"
  },
  sadachbia: {
    voiceName: "Sadachbia",
    style: "Quiet, softly monotonous British male deadpan voice, mildly eccentric and faintly baffled, unhurried close-mic understatement with dry comedic timing"
  },
  puck: {
    voiceName: "Puck",
    style: "Casual, slightly cheeky deadpan British male voice, understated and laconic with dry offbeat humour and relaxed flat delivery"
  }
};

const MAX_MESSAGE_CHARS = 500;
const MAX_TTS_CHARS = 360;
const MAX_HISTORY_TURNS = 10;
const MAX_IMAGE_B64_CHARS = 95000;  // ~70KB JPEG ceiling
const MAX_AUDIO_B64_CHARS = 650000; // ~480KB compressed audio ceiling (~18s spoken turn)
const ALLOWED_AUDIO_MIMES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/mpeg",
  "audio/aac",
  "audio/flac"
]);
const MIN_COOLDOWN_MS = 1800;       // fast enough for fluid back-and-forth voice chat

// In-memory fallback counters when BUST_KV is not bound
const mem = {
  dayKey: "",
  dayCount: 0,
  ttsDayCount: 0,
  ipHour: new Map(),
  ttsIpHour: new Map(),
  ipLast: new Map(),
  workingTtsModel: ""
};

function utcDayKey() {
  return new Date().toISOString().slice(0, 10);
}

function utcHourKey() {
  return new Date().toISOString().slice(0, 13);
}

function getAllowedOrigins(env) {
  const configured = (env.ALLOWED_ORIGIN || "https://rigal-dev.github.io")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (env.ALLOW_LOCALHOST === "true") {
    configured.push("http://localhost:8000", "http://localhost:3000", "http://127.0.0.1:8000");
  }
  return configured;
}

function corsHeaders(origin, allowed) {
  const allow = origin && allowed.includes(origin) ? origin : allowed[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function jsonResponse(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

async function checkAndIncrementLimits(env, ip) {
  const dailyLimit = Math.max(1, parseInt(env.DAILY_LIMIT || "250", 10) || 250);
  const ipHourlyLimit = Math.max(1, parseInt(env.IP_HOURLY_LIMIT || "25", 10) || 25);
  const now = Date.now();
  const day = utcDayKey();
  const hour = utcHourKey();

  const lastTs = mem.ipLast.get(ip) || 0;
  if (now - lastTs < MIN_COOLDOWN_MS) {
    return {
      ok: false,
      code: "cooldown",
      status: 429,
      message: "One moment — let me catch that."
    };
  }

  if (env.BUST_KV) {
    const dayKey = `day:${day}`;
    const ipKey = `ip:${hour}:${ip}`;

    const [dayRaw, ipRaw] = await Promise.all([
      env.BUST_KV.get(dayKey),
      env.BUST_KV.get(ipKey)
    ]);

    const dayCount = parseInt(dayRaw || "0", 10) || 0;
    const ipCount = parseInt(ipRaw || "0", 10) || 0;

    if (dayCount >= dailyLimit) {
      return {
        ok: false,
        code: "daily_limit",
        status: 429,
        message: "Today's shared conversation quota is resting — add your own Gemini key to keep talking."
      };
    }

    if (ipCount >= ipHourlyLimit) {
      return {
        ok: false,
        code: "ip_limit",
        status: 429,
        message: "Hourly limit reached — pause a bit or add your own Gemini key."
      };
    }

    mem.ipLast.set(ip, now);
    await Promise.all([
      env.BUST_KV.put(dayKey, String(dayCount + 1), { expirationTtl: 90000 }),
      env.BUST_KV.put(ipKey, String(ipCount + 1), { expirationTtl: 4000 })
    ]);
    return { ok: true, remainingDay: dailyLimit - dayCount - 1 };
  }

  if (mem.dayKey !== day) {
    mem.dayKey = day;
    mem.dayCount = 0;
    mem.ipHour.clear();
  }

  const ipHourKey = `${hour}:${ip}`;
  const ipCount = mem.ipHour.get(ipHourKey) || 0;

  if (mem.dayCount >= dailyLimit) {
    return {
      ok: false,
      code: "daily_limit",
      status: 429,
      message: "Today's shared conversation quota is resting — add your own Gemini key to keep talking."
    };
  }

  if (ipCount >= ipHourlyLimit) {
    return {
      ok: false,
      code: "ip_limit",
      status: 429,
      message: "Hourly limit reached — pause a bit or add your own Gemini key."
    };
  }

  mem.ipLast.set(ip, now);
  mem.dayCount += 1;
  mem.ipHour.set(ipHourKey, ipCount + 1);
  return { ok: true, remainingDay: dailyLimit - mem.dayCount };
}

function sanitizeContents(body) {
  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  const rawAudio = typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
  if (!message && !rawAudio) return null;

  const contents = [];
  if (Array.isArray(body.history)) {
    const recent = body.history.slice(-MAX_HISTORY_TURNS);
    for (const turn of recent) {
      if (!turn || (turn.role !== "user" && turn.role !== "model")) continue;
      const text = typeof turn.text === "string" ? turn.text.trim().slice(0, MAX_MESSAGE_CHARS) : "";
      if (text) {
        contents.push({ role: turn.role, parts: [{ text }] });
      }
    }
  }

  const userParts = [];
  if (typeof body.imageBase64 === "string" && body.imageBase64.length > 0) {
    if (body.imageBase64.length > MAX_IMAGE_B64_CHARS) {
      return { error: "Camera snapshot too large." };
    }
    if (/^[A-Za-z0-9+/=]+$/.test(body.imageBase64)) {
      userParts.push({
        inline_data: { mime_type: "image/jpeg", data: body.imageBase64 }
      });
    }
  }

  if (rawAudio) {
    if (rawAudio.length > MAX_AUDIO_B64_CHARS) {
      return { error: "Voice clip too long — try a shorter sentence." };
    }
    if (!/^[A-Za-z0-9+/=]+$/.test(rawAudio)) {
      return { error: "Invalid audio encoding." };
    }
    const baseMime = (typeof body.audioMimeType === "string" ? body.audioMimeType : "audio/webm")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const audioMime = ALLOWED_AUDIO_MIMES.has(baseMime) ? baseMime : "audio/webm";
    userParts.push({
      inline_data: { mime_type: audioMime, data: rawAudio }
    });
  }

  userParts.push({
    text: message || "The viewer just spoke to you in the attached audio clip. Listen carefully to what they actually said and reply directly to them in conversation. If the clip is only silence or background noise, briefly ask them to repeat themselves in Holly's dry deadpan."
  });
  contents.push({ role: "user", parts: userParts });

  return { contents };
}

function buildGeminiBody(contents, model) {
  const generationConfig = {
    temperature: 0.8,
    maxOutputTokens: 160
  };
  // Disable thinking latency on Gemini 2.5 Flash for snappy live conversation
  if (/^gemini-2\.5-/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  return {
    system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
    contents,
    generationConfig
  };
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function ensureWavBytes(rawBytes, mimeType) {
  // Already a standard RIFF/WAVE file (default output of Gemini 3.8 TTS)
  if (
    rawBytes.length >= 12 &&
    rawBytes[0] === 0x52 && rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 && rawBytes[3] === 0x46
  ) {
    return rawBytes;
  }

  // Raw 16-bit mono signed PCM (Gemini 3.1 / 2.5 TTS fallback): prepend 44-byte WAV header
  const rateMatch = String(mimeType || "").match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) || 24000 : 24000;
  const dataLen = rawBytes.length;
  const wav = new Uint8Array(44 + dataLen);
  const view = new DataView(wav.buffer);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) wav[off + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);           // PCM chunk size
  view.setUint16(20, 1, true);            // PCM format
  view.setUint16(22, 1, true);            // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);            // block align
  view.setUint16(34, 16, true);           // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataLen, true);
  wav.set(rawBytes, 44);
  return wav;
}

async function checkAndIncrementTtsLimits(env, ip) {
  const dailyLimit = Math.max(1, parseInt(env.DAILY_LIMIT || "250", 10) || 250) * 3;
  const ipHourlyLimit = Math.max(1, parseInt(env.IP_HOURLY_LIMIT || "25", 10) || 25) * 4;
  const day = utcDayKey();
  const hour = utcHourKey();

  if (mem.dayKey !== day) {
    mem.dayKey = day;
    mem.dayCount = 0;
    mem.ttsDayCount = 0;
    mem.ipHour.clear();
    mem.ttsIpHour.clear();
  }

  const ipHourKey = `${hour}:${ip}`;
  const ipCount = mem.ttsIpHour.get(ipHourKey) || 0;
  if (mem.ttsDayCount >= dailyLimit) {
    return { ok: false, code: "tts_daily_limit", status: 429, message: "Daily voice synthesis limit reached." };
  }
  if (ipCount >= ipHourlyLimit) {
    return { ok: false, code: "tts_ip_limit", status: 429, message: "Hourly voice synthesis limit reached." };
  }

  mem.ttsDayCount += 1;
  mem.ttsIpHour.set(ipHourKey, ipCount + 1);
  return { ok: true };
}

function buildTtsBody(text, profile, model) {
  const isV38 = /^gemini-3\.8-/i.test(model);
  const part = isV38
    ? { text, speechMetadata: { style: profile.style } }
    : { text: `Speak in a ${profile.style.toLowerCase()}:\n\n${text}` };

  return {
    contents: [{ parts: [part] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: profile.voiceName
          }
        }
      }
    }
  };
}

async function handleTtsRequest(body, env, ip, headers) {
  const rawText = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim().slice(0, MAX_TTS_CHARS) : "";
  if (!rawText) {
    return jsonResponse({ error: "empty_text", message: "Text is required." }, 400, headers);
  }

  const limit = await checkAndIncrementTtsLimits(env, ip);
  if (!limit.ok) {
    return jsonResponse({ error: limit.code, message: limit.message }, limit.status, headers);
  }

  const voiceKey = typeof body.voice === "string" ? body.voice.trim().toLowerCase() : "enceladus";
  const profile = VOICE_PROFILES[voiceKey] || VOICE_PROFILES.enceladus;

  const preferred = (env.GEMINI_TTS_MODEL || mem.workingTtsModel || "").trim();
  const models = preferred
    ? [preferred, ...TTS_MODELS.filter((m) => m !== preferred)]
    : TTS_MODELS;

  let lastErr = "Upstream TTS failed.";
  for (const model of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY
        },
        body: JSON.stringify(buildTtsBody(rawText, profile, model))
      });

      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        const parts = payload.candidates?.[0]?.content?.parts || [];
        const audioPart = parts.find((p) => (p?.inlineData?.data || p?.inline_data?.data));
        const inline = audioPart?.inlineData || audioPart?.inline_data;
        if (inline && inline.data) {
          mem.workingTtsModel = model;
          const rawBytes = base64ToBytes(inline.data);
          const wavBytes = ensureWavBytes(rawBytes, inline.mimeType || inline.mime_type);
          return new Response(wavBytes, {
            status: 200,
            headers: {
              "Content-Type": "audio/wav",
              "Cache-Control": "no-store",
              "X-Bust-Tts-Model": model,
              "X-Bust-Voice": profile.voiceName,
              ...headers
            }
          });
        }
      }

      lastErr = payload?.error?.message || `HTTP ${res.status}`;
      if (res.status !== 404 && res.status !== 400 && res.status !== 403) break;
    } catch (err) {
      lastErr = err && err.message ? err.message : "Network error";
      break;
    }
  }

  return jsonResponse({ error: "tts_failed", message: lastErr }, 502, headers);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = getAllowedOrigins(env);
    const headers = corsHeaders(origin, allowed);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
      return jsonResponse({ ok: true, service: "bust-proxy", voices: Object.keys(VOICE_PROFILES) }, 200, headers);
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", message: "Use POST." }, 405, headers);
    }

    if (!origin || !allowed.includes(origin)) {
      return jsonResponse({ error: "forbidden_origin", message: "Origin not allowed." }, 403, headers);
    }

    if (!env.GEMINI_API_KEY) {
      return jsonResponse(
        { error: "not_configured", message: "Proxy missing GEMINI_API_KEY secret." },
        503,
        headers
      );
    }

    let body;
    try {
      body = await request.json();
    } catch (_) {
      return jsonResponse({ error: "bad_json", message: "Invalid JSON body." }, 400, headers);
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";

    if (url.pathname === "/api/tts") {
      return handleTtsRequest(body, env, ip, headers);
    }

    const sanitized = sanitizeContents(body);
    if (!sanitized) {
      return jsonResponse({ error: "empty_message", message: "Message is required." }, 400, headers);
    }
    if (sanitized.error) {
      return jsonResponse({ error: "invalid_payload", message: sanitized.error }, 400, headers);
    }
    const limit = await checkAndIncrementLimits(env, ip);
    if (!limit.ok) {
      return jsonResponse({ error: limit.code, message: limit.message }, limit.status, headers);
    }

    const wantStream = Boolean(body.stream);
    const preferred = (env.GEMINI_MODEL || "").trim();
    const models = preferred
      ? [preferred, ...FALLBACK_MODELS.filter((m) => m !== preferred)]
      : FALLBACK_MODELS;

    let lastErr = "Upstream Gemini error.";
    for (const model of models) {
      try {
        const endpoint = wantStream
          ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
          : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": env.GEMINI_API_KEY
          },
          body: JSON.stringify(buildGeminiBody(sanitized.contents, model))
        });

        if (res.ok) {
          if (wantStream && res.body) {
            return new Response(res.body, {
              status: 200,
              headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-store",
                ...headers
              }
            });
          }

          const payload = await res.json().catch(() => ({}));
          const reply = (payload.candidates?.[0]?.content?.parts || [])
            .map((p) => p.text || "")
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();

          if (reply) {
            return jsonResponse({ reply, model }, 200, headers);
          }
        }

        const errPayload = await res.json().catch(() => ({}));
        lastErr = errPayload?.error?.message || `HTTP ${res.status}`;
        if (res.status !== 404) break;
      } catch (err) {
        lastErr = err && err.message ? err.message : "Network error";
        break;
      }
    }

    return jsonResponse({ error: "upstream_failed", message: lastErr }, 502, headers);
  }
};
