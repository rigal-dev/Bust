# Bust

Framed full-viewport living ASCII portrait studies that can converse via the Gemini API.

Live: https://rigal-dev.github.io/Bust/

## Talking to the head (Gemini API)

Click **Key** in the bottom margin and paste a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). The key is stored only in your browser's `localStorage` and sent directly to `generativelanguage.googleapis.com` via the `x-goog-api-key` header.

- Type in the bottom bar or use **Mic** (Web Speech API) to speak.
- Replies are spoken aloud via browser SpeechSynthesis (toggleable with **Audio**) with real-time ASCII facial animations: jaw drop, mouth articulation, natural blinks, eyebrow raises, and conversational head nods/tilt.
- Click **Test voice** inside the Key drawer to preview the talking animations without an API key.

## Adding new portraits

### Live in the browser
Drag and drop any image onto the framed viewport (or click **+**) to preview it live and switch between studies with `←` / `→` or swipe.

### Permanently to the published gallery
Convert a portrait image and append it to `portraits.js`:

```bash
python3 scripts/add_portrait.py path/to/portrait.png --id 02 --title "Study II" --out portraits.js
```

Then commit and push `portraits.js` to `main`.
