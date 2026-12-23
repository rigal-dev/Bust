# Bust Gemini Proxy (Cloudflare Worker)

Tiny serverless proxy so visitors to https://rigal-dev.github.io/Bust/ can talk to the head immediately without entering an API key, while keeping your `GEMINI_API_KEY` private and capped.

## Built-in guardrails
- **Origin lock:** Accepts `POST` requests only from `https://rigal-dev.github.io`.
- **Prompt & output lock:** Enforces Bust's persona `system_instruction`, `maxOutputTokens: 180`, max 500-char messages, and max ~70KB camera frames.
- **Hard daily cap:** `DAILY_LIMIT = 250` requests/day across all visitors.
- **Per-IP rate limit:** `IP_HOURLY_LIMIT = 15` requests/hour + 3.5s cooldown per IP.

## Deploy in 2 minutes (Cloudflare free tier)

1. Log in to Cloudflare:
   ```bash
   cd worker
   npx wrangler login
   ```
2. *(Optional, recommended for exact global daily counting)* Create a KV namespace:
   ```bash
   npx wrangler kv namespace create BUST_KV
   ```
   Uncomment the `[[kv_namespaces]]` block in `wrangler.toml` and paste the returned `id`.
3. Store your Gemini API key as an encrypted Worker secret (never committed to Git):
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   ```
4. Deploy:
   ```bash
   npx wrangler deploy
   ```
   Wrangler prints your live URL (e.g. `https://bust-proxy.<your-subdomain>.workers.dev`).
5. Paste that URL into `const PROXY_URL = "https://bust-proxy.<your-subdomain>.workers.dev";` near the top of `../index.html`, commit, and push to `main`.

You can also test a Worker URL live without editing code by opening:
`https://rigal-dev.github.io/Bust/?proxy=https://bust-proxy.<your-subdomain>.workers.dev`
