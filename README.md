# Prank Call AI

A private dashboard for creating ElevenLabs text-to-speech messages, placing consent-gated calls through Twilio, and keeping the generated MP3 recordings in a library.

## Important use rules

- Only call people who have agreed to receive AI-generated calls.
- The call begins and ends with a clear AI-generated disclosure.
- Calls use the Twilio number configured by the account owner; caller-ID spoofing is not supported.
- The website saves the generated AI message audio. It does **not** record the recipient or the phone conversation.
- Do not use this for threats, emergencies, harassment, impersonation, or deceptive claims.

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env
```

Fill in the environment variables in `.env`, then run:

```bash
npm start
```

Open http://localhost:3000.

## Required service setup

1. **ElevenLabs:** create an API key in your ElevenLabs account. The voice picker loads the voices available to that key.
2. **Twilio:** configure an account SID, auth token, and a Twilio-owned or verified outbound phone number. Trial accounts may only call verified destination numbers.
3. **Public HTTPS hosting:** deploy the Node app to a host with a persistent disk and set `BASE_URL` to its public HTTPS origin. Twilio must be able to reach the `/twiml` and `/public-audio` endpoints.
4. Set a strong `ADMIN_PASSWORD` and a random `SESSION_SECRET`. Keep all secrets in your host's secret/environment settings, never in GitHub source files.

### Environment variables

See `.env.example` for the full list. `ALLOWED_NUMBERS` can optionally restrict calls to a comma-separated allowlist of E.164 numbers (for example, `+14155550123,+14155550124`). When configured, numbers outside that list are rejected.

## Deployment notes

- Build/install command: `npm install`
- Start command: `npm start`
- Runtime: Node.js 20+
- Mount a persistent disk for the app's `data/` directory. The generated MP3 files and call history are stored there. Without persistent storage, recordings may disappear when the host replaces the container.
- Use HTTPS and set `NODE_ENV=production`.
- The included Express in-memory session store is intended for a single app instance. For multi-instance production deployments, replace it with a persistent session store.

## Security

The dashboard is protected by a password login and rate-limited login/call endpoints. Keep the repository private if desired, but remember that private source control does not replace setting environment secrets on the hosting provider.
