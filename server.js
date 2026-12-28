const express = require('express');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const need = ['ELEVENLABS_API_KEY', 'TWILIO_SID', 'TWILIO_TOKEN', 'TWILIO_FROM', 'PUBLIC_URL', 'SITE_PASSWORD'];
const missing = need.filter(k => !process.env[k]);
if (missing.length) { console.error('Fill these in env.txt:', missing.join(', ')); process.exit(1); }
const { ELEVENLABS_API_KEY: KEY, TWILIO_SID: SID, TWILIO_TOKEN: TOKEN, TWILIO_FROM: FROM, SITE_PASSWORD } = process.env;
const BASE = process.env.PUBLIC_URL.replace(/\/$/, '');

const client = twilio(SID, TOKEN);
const dir = n => { const d = path.join(__dirname, n); fs.mkdirSync(d, { recursive: true }); return d; };
const CLIPS = dir('clips'), RECS = dir('recordings');
const DB = path.join(__dirname, 'data.json');
const db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { approved: [], asked: {}, calls: [] };
const save = () => fs.writeFileSync(DB, JSON.stringify(db, null, 2));
const phone = n => { const p = String(n || '').replace(/[^\d+]/g, ''); return /^\+\d{8,15}$/.test(p) ? p : null; };
const say = text => { const r = new twilio.twiml.VoiceResponse(); r.say(text); return r.toString(); };

const app = express();
app.use(express.json(), express.urlencoded({ extended: false }));

// Twilio callbacks: only accept requests signed by Twilio
const signed = (req, res, next) =>
  twilio.validateRequest(TOKEN, req.headers['x-twilio-signature'], BASE + req.originalUrl, req.body)
    ? next() : res.sendStatus(403);

app.post('/hook/consent', signed, (req, res) => {
  const yes = req.body.Digits === '1';
  if (yes && !db.approved.includes(req.body.To)) { db.approved.push(req.body.To); save(); }
  res.type('xml').send(say(yes ? 'You are in. Good luck.' : 'No problem. You will not be added.'));
});

app.post('/hook/key', signed, (req, res) => {
  if (req.body.Digits === '9') { db.approved = db.approved.filter(n => n !== req.body.To); save(); }
  res.type('xml').send(say('Goodbye.'));
});

app.post('/hook/recording', signed, async (req, res) => {
  res.sendStatus(204);
  const call = db.calls.find(c => c.id === req.query.id);
  if (!call) return;
  const r = await fetch(req.body.RecordingUrl + '.mp3', {
    headers: { Authorization: 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64') }
  });
  if (!r.ok) return console.error('Recording download failed', r.status);
  fs.writeFileSync(path.join(RECS, call.id + '.mp3'), Buffer.from(await r.arrayBuffer()));
  call.ready = true; save();
});

app.use('/clips', express.static(CLIPS));

// Everything below needs your password
app.use((req, res, next) => {
  const auth = Buffer.from((req.headers.authorization || '').split(' ')[1] || '', 'base64').toString();
  if (auth.slice(auth.indexOf(':') + 1) === SITE_PASSWORD) return next();
  res.set('WWW-Authenticate', 'Basic').status(401).send('Password required');
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/recordings', express.static(RECS));
app.get('/api/state', (req, res) => res.json({ approved: db.approved, calls: db.calls }));

const wrap = fn => (req, res) => fn(req, res).catch(e => res.status(500).json({ error: e.message }));

app.get('/api/voices', wrap(async (req, res) => {
  const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': KEY } });
  if (!r.ok) throw new Error('ElevenLabs rejected the request. Check your API key.');
  const { voices } = await r.json();
  res.json(voices.filter(v => v.category === 'premade').map(v => ({ id: v.voice_id, name: v.name })));
}));

app.post('/api/ask', wrap(async (req, res) => {
  const to = phone(req.body.number);
  if (!to) return res.status(400).json({ error: 'Use the format +15551234567' });
  if (Date.now() - (db.asked[to] || 0) < 864e5) return res.status(429).json({ error: 'Already asked today.' });
  const t = new twilio.twiml.VoiceResponse();
  const g = t.gather({ numDigits: 1, action: BASE + '/hook/consent', timeout: 10 });
  g.say('Someone you know wants to send you A I prank calls, which will be recorded. Press 1 to agree. Otherwise, hang up.');
  await client.calls.create({ to, from: FROM, twiml: t.toString() });
  db.asked[to] = Date.now(); save();
  res.json({ ok: true });
}));

app.post('/api/call', wrap(async (req, res) => {
  const to = phone(req.body.number);
  const { voice, script } = req.body;
  const lines = String(script || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 8);
  if (!to || !db.approved.includes(to)) return res.status(403).json({ error: 'He has not pressed 1 yet.' });
  if (!lines.length || lines.join('').length > 800) return res.status(400).json({ error: 'Write 1 to 8 lines, under 800 characters.' });
  if (db.calls.some(c => c.number === to && Date.now() - c.at < 120000)) return res.status(429).json({ error: 'Wait 2 minutes between calls.' });

  const id = randomUUID();
  const t = new twilio.twiml.VoiceResponse();
  const g = t.gather({ numDigits: 1, action: BASE + '/hook/key', timeout: 3 });
  g.say('This is an A I voice call, and it is recorded. Press 9 to opt out.');
  for (const [i, text] of lines.entries()) {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`, {
      method: 'POST',
      headers: { 'xi-api-key': KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' })
    });
    if (!r.ok) throw new Error('Voice generation failed: ' + (await r.text()).slice(0, 200));
    fs.writeFileSync(path.join(CLIPS, `${id}-${i}.mp3`), Buffer.from(await r.arrayBuffer()));
    g.play(`${BASE}/clips/${id}-${i}.mp3`);
    g.pause({ length: 5 }); // time for him to answer
  }
  await client.calls.create({
    to, from: FROM, twiml: t.toString(), record: true,
    recordingStatusCallback: `${BASE}/hook/recording?id=${id}`
  });
  db.calls.unshift({ id, number: to, script: lines.join(' / '), at: Date.now(), ready: false });
  save();
  res.json({ ok: true });
}));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Prank Line running on http://localhost:${PORT}`));
