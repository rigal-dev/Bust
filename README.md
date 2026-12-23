# Bust

Framed full-viewport living ASCII portrait studies that can converse via the Gemini API and react to your live video feed and body language.

Live: https://rigal-dev.github.io/Bust/

## Talking to the head (Gemini API)

### Zero-key shared mode (recommended for visitors)
Deploy the included Cloudflare Worker proxy in [`worker/`](worker/README.md) with your own `GEMINI_API_KEY` stored as a Worker secret, then set `PROXY_URL` near the top of `index.html`. Visitors can talk immediately with no API key, protected by an origin lock, server-side prompt enforcement, per-IP rate limits, and a hard global daily cap.

### Personal API key (BYOK fallback)
Click **Key** in the bottom margin and paste a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). The key is stored only in your browser's `localStorage` and sent directly to `generativelanguage.googleapis.com` via the `x-goog-api-key` header.

- Type in the bottom bar or use **Mic** (Web Speech API) to speak.
- Replies are spoken aloud via browser SpeechSynthesis (toggleable with **Audio**) with real-time ASCII facial animations: jaw drop, mouth articulation, natural blinks, eyebrow raises, warm smiles, and conversational head nods/tilt.
- Click **Test voice** inside the Key drawer to preview the talking animations without an API key.

## Live video feed & body-language reactions

Click **Cam** in the bottom margin to enable your front camera (strictly opt-in; click **Cam** again to stop all camera tracks immediately).

- **Real-time local reactions (zero latency, works even without an API key):** Bust tracks your position and movement at ~12fps locally in the browser—following you with its eyes and subtle head tilt, perking up when you lean in, nodding back when you nod, tilting curiously on a head shake, and smiling/greeting when you wave.
- **Multimodal Gemini Vision:** When **Cam** is on and a Gemini key is saved, Bust sees a fresh snapshot when you talk, spontaneously reacts to clear gestures (with cooldown), or comments immediately when you click the small corner preview thumbnail.

## Adding new portraits

### Live in the browser
Drag and drop any image onto the framed viewport (or click **+**) to preview it live and switch between studies with `←` / `→` or swipe.

### Permanently to the published gallery
Convert a portrait image and append it to `portraits.js`:

```bash
python3 scripts/add_portrait.py path/to/portrait.png --id 02 --title "Study II" --out portraits.js
```

Then commit and push `portraits.js` to `main`.
