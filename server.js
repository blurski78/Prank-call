import "dotenv/config";
import express from "express";
import session from "express-session";
import rateLimit from "express-rate-limit";
import twilio from "twilio";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, "data");
const AUDIO_DIR = path.join(DATA_DIR, "recordings");
const DB_FILE = path.join(DATA_DIR, "calls.json");
const BASE_URL = (process.env.BASE_URL || "").replace(/\/$/, "");

await fs.mkdir(AUDIO_DIR, { recursive: true });
app.use(express.json({ limit: "32kb" }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  name: "prankcall.sid",
  secret: process.env.SESSION_SECRET || "development-only-change-me",
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, "public")));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });
const actionLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const requireAuth = (req, res, next) => req.session?.authenticated ? next() : res.status(401).json({ error: "Please sign in again." });

async function readCalls() {
  try { return JSON.parse(await fs.readFile(DB_FILE, "utf8")); }
  catch { return []; }
}
async function writeCalls(calls) {
  await fs.writeFile(DB_FILE, JSON.stringify(calls, null, 2), "utf8");
}
function cleanText(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function configMissing(names) {
  return names.filter(name => !process.env[name]);
}

app.get("/api/session", (req, res) => res.json({ authenticated: !!req.session?.authenticated }));
app.post("/api/login", loginLimiter, (req, res) => {
  if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
    return res.status(503).json({ error: "Set ADMIN_PASSWORD and SESSION_SECRET in your hosting environment first." });
  }
  const supplied = Buffer.from(String(req.body.password || ""));
  const expected = Buffer.from(process.env.ADMIN_PASSWORD);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: "Incorrect password." });
  }
  req.session.authenticated = true;
  res.json({ authenticated: true });
});
app.post("/api/logout", requireAuth, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get("/api/voices", requireAuth, async (req, res) => {
  const missing = configMissing(["ELEVENLABS_API_KEY"]);
  if (missing.length) return res.status(503).json({ error: "Add your ElevenLabs API key to the server environment." });
  try {
    const response = await fetch("https://api.elevenlabs.io/v1/voices", {
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY }
    });
    const data = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: data.detail?.message || "Could not load voices." });
    res.json({ voices: (data.voices || []).map(v => ({ voice_id: v.voice_id, name: v.name, category: v.category })) });
  } catch { res.status(502).json({ error: "ElevenLabs could not be reached." }); }
});

app.get("/api/calls", requireAuth, async (req, res) => {
  const calls = await readCalls();
  res.json({ calls: calls.map(({ id, createdAt, voiceName, text, status, audioUrl, to }) =>
    ({ id, createdAt, voiceName, text, status, audioUrl, to: to ? to.replace(/\d(?=\d{4})/g, "•") : "" })) });
});

app.get("/recordings/:id.mp3", requireAuth, async (req, res) => {
  if (!/^[a-f0-9-]{20,40}$/i.test(req.params.id)) return res.sendStatus(404);
  const file = path.join(AUDIO_DIR, req.params.id + ".mp3");
  try { await fs.access(file); res.setHeader("Content-Type", "audio/mpeg"); res.sendFile(file); }
  catch { res.sendStatus(404); }
});

// Twilio fetches this TwiML after the recipient answers. No call audio is recorded.
app.get("/twiml/:id", async (req, res) => {
  if (!BASE_URL) return res.sendStatus(503);
  const calls = await readCalls();
  const call = calls.find(c => c.id === req.params.id);
  if (!call) return res.sendStatus(404);
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="alice">Hello. This is an AI generated prank message. The following message was created with artificial intelligence.</Say><Play>${BASE_URL}/public-audio/${call.id}.mp3</Play><Pause length="1"/><Say voice="alice">That was an AI generated message. Have a good day.</Say></Response>`;
  res.type("text/xml").send(xml);
});
app.get("/public-audio/:id.mp3", async (req, res) => {
  if (!/^[a-f0-9-]{20,40}$/i.test(req.params.id)) return res.sendStatus(404);
  const file = path.join(AUDIO_DIR, req.params.id + ".mp3");
  try { await fs.access(file); res.setHeader("Content-Type", "audio/mpeg"); res.sendFile(file); }
  catch { res.sendStatus(404); }
});

app.post("/api/create-call", requireAuth, actionLimiter, async (req, res) => {
  const missing = configMissing(["ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER", "BASE_URL"]);
  if (missing.length) return res.status(503).json({ error: "Finish the server setup first. Missing: " + missing.join(", ") });
  const to = cleanText(req.body.to, 24);
  const text = cleanText(req.body.text, 1200);
  const voiceId = cleanText(req.body.voiceId, 100);
  if (!/^\+[1-9]\d{7,14}$/.test(to)) return res.status(400).json({ error: "Enter a valid phone number in international format, such as +14155550123." });
  if (!text || text.length < 3) return res.status(400).json({ error: "Write a message first." });
  if (!voiceId) return res.status(400).json({ error: "Choose an ElevenLabs voice." });
  if (req.body.consent !== true) return res.status(400).json({ error: "Confirm that the recipient has agreed to receive an AI-generated call." });
  const allowed = (process.env.ALLOWED_NUMBERS || "").split(",").map(x => x.trim()).filter(Boolean);
  if (allowed.length && !allowed.includes(to)) return res.status(403).json({ error: "This number is not on your allowed recipient list." });

  const id = crypto.randomUUID();
  try {
    const tts = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.55, similarity_boost: 0.75 } })
    });
    if (!tts.ok) {
      const detail = await tts.text();
      return res.status(502).json({ error: "ElevenLabs error: " + detail.slice(0, 240) });
    }
    const audio = Buffer.from(await tts.arrayBuffer());
    await fs.writeFile(path.join(AUDIO_DIR, id + ".mp3"), audio);
    const voiceResponse = await fetch("https://api.elevenlabs.io/v1/voices");
    const voiceData = voiceResponse.ok ? await voiceResponse.json() : { voices: [] };
    const voiceName = voiceData.voices?.find(v => v.voice_id === voiceId)?.name || "ElevenLabs voice";
    const record = { id, to, text, voiceName, createdAt: new Date().toISOString(), status: "Audio saved", audioUrl: `/recordings/${id}.mp3`, twilioSid: null };
    const calls = await readCalls();
    calls.unshift(record);
    await writeCalls(calls);

    const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    const call = await client.calls.create({
      to, from: process.env.TWILIO_PHONE_NUMBER,
      url: `${BASE_URL}/twiml/${id}`,
      statusCallback: `${BASE_URL}/api/twilio-status/${id}`,
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      statusCallbackMethod: "POST"
    });
    record.twilioSid = call.sid;
    record.status = call.status || "Call queued";
    await writeCalls(calls);
    res.json({ ok: true, id, status: record.status, audioUrl: record.audioUrl });
  } catch (error) {
    const calls = await readCalls();
    const record = calls.find(c => c.id === id);
    if (record) { record.status = "Call failed: " + String(error.message || "Unknown error").slice(0, 120); await writeCalls(calls); }
    res.status(502).json({ error: "Could not place the call. Check your Twilio settings and account permissions. " + String(error.message || "").slice(0, 160) });
  }
});

app.post("/api/twilio-status/:id", express.urlencoded({ extended: false }), async (req, res) => {
  const calls = await readCalls();
  const record = calls.find(c => c.id === req.params.id);
  if (record && req.body.CallStatus) { record.status = req.body.CallStatus; await writeCalls(calls); }
  res.sendStatus(204);
});

app.delete("/api/calls/:id", requireAuth, async (req, res) => {
  const calls = await readCalls();
  const record = calls.find(c => c.id === req.params.id);
  if (!record) return res.sendStatus(404);
  await fs.rm(path.join(AUDIO_DIR, record.id + ".mp3"), { force: true });
  await writeCalls(calls.filter(c => c.id !== req.params.id));
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`Prank Call AI listening on port ${PORT}`));
