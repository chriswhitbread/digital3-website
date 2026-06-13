# Chat assistant setup

The site has an LLM chatbot (floating button, bottom-right) powered by the Claude API
(`claude-opus-4-8`) via the Worker. One secret is required on top of the existing
contact-form setup:

```sh
wrangler secret put ANTHROPIC_API_KEY    # sk-ant-… from console.anthropic.com
```

## How it works

- **`POST /api/chat/start`** — the widget verifies the visitor with the existing
  Turnstile sitekey, and the Worker exchanges that for a 2-hour HMAC-signed session
  token (no storage; signed with a key derived from `TURNSTILE_SECRET_KEY`).
- **`POST /api/chat`** — takes the session token plus the conversation history
  (the API is stateless) and streams the reply back as server-sent events.
- **Lead capture** — the model has one tool, `capture_lead`. When a visitor shares
  their name, email and what they need, the Worker emails it to `CONTACT_TO` via
  Resend, the same path as the contact form (subject marked "website chat").
- The system prompt (services, NextUp, behaviour rules) lives in
  `worker/index.js` (`CHAT_SYSTEM_PROMPT`) — edit it there when the offering changes.

## Abuse limits

Built in: Turnstile gate, 30-message / 24K-character conversation cap, 1024 output
tokens per reply, 3 tool rounds per request. For belt-and-braces, add a Cloudflare
WAF rate-limiting rule on `/api/chat` (e.g. 20 requests/min per IP) in the dashboard.

## Optional: Cloudflare AI Gateway

For request logs, analytics, caching and per-key rate limits, create an AI Gateway in
the Cloudflare dashboard and point the Worker at it:

```toml
# wrangler.toml [vars]
ANTHROPIC_BASE_URL = "https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway>/anthropic"
```

No code change needed — the Worker uses `api.anthropic.com` directly when the var
is unset.
