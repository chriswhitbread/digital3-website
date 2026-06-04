# Contact form — setup checklist

The contact form on the homepage posts to a Cloudflare Worker (`worker/index.js`)
that **verifies Cloudflare Turnstile** (spam protection, same as nextupai.app) and
**emails the submission via Resend**. The form + Worker are built and tested; it
just needs three credentials wired up.

Everything below the line is verified working with Turnstile **test keys** and a
dummy email key — validated end-to-end in a real browser via `wrangler dev`
(form → Turnstile → Worker → Resend). To go live, do these steps.

> ⚠️ **Do not run `./deploy.sh` until steps 1–2 are done.** Deploying the current
> tree would put the **Turnstile *test* sitekey** live (a visible "testing only"
> widget with zero spam protection) and a Worker with **no secrets set**, so every
> real submission would fail. That's worse than the current live site. Wire the real
> sitekey into `index.html` and set both secrets first, then deploy.

---

## 1. Create the Turnstile widget  →  gives 2 keys

Cloudflare dashboard → **Turnstile** → **Add widget**:
- Name: `digital3-website`
- Hostnames: `digital3.com.au` (add `www.digital3.com.au` too if used)
- Widget mode: **Managed**

Copy the two keys it gives you:
- **Site Key** (public) → replace the placeholder in `index.html`:
  `data-sitekey="1x00000000000000000000AA"` → your real site key.
- **Secret Key** (private) → set as a Worker secret:
  ```
  wrangler secret put TURNSTILE_SECRET_KEY
  ```
  (paste the secret key when prompted)

## 2. Create a Resend account + API key  →  gives 1 key

[resend.com](https://resend.com) (free tier is plenty):
- Create an API key → set it as a Worker secret:
  ```
  wrangler secret put RESEND_API_KEY
  ```
- **Until you verify your domain (step 4)**, the Worker sends from Resend's shared
  sender `onboarding@resend.dev` (already set in `wrangler.toml`).
  > ⚠️ **Resend's shared sender only delivers to your own Resend account email.**
  > So for the unverified-domain phase to actually reach you, **sign up for Resend
  > with `chris.whitbread@gmail.com`** (the current `CONTACT_TO`). If you sign up
  > with a different email, do **step 4** (verify the domain) before expecting
  > submissions to arrive — otherwise they'll silently fail.

## 3. Where the email lands

Set in `wrangler.toml` under `[vars]`:
- `CONTACT_TO` — currently `chris.whitbread@gmail.com` so submissions arrive
  **today**. Change to `hello@digital3.com.au` once that mailbox exists in Fastmail
  (see below), then redeploy.

## 4. (Recommended) Verify digital3.com.au in Resend

For best deliverability and a branded sender:
- In Resend, add & verify the domain `digital3.com.au` (adds a few DNS records that
  coexist with your existing Fastmail records).
- Then change `CONTACT_FROM` in `wrangler.toml` to e.g.
  `"Digital3 <noreply@digital3.com.au>"` and redeploy.

## 5. Fastmail: create hello@digital3.com.au

Separately — the site's `mailto:hello@digital3.com.au` link (and the eventual
`CONTACT_TO`) need that mailbox to exist. In **Fastmail**, add `hello@` as a mailbox
or alias. The domain's mail is already on Fastmail, so this is the only missing piece.

---

## Deploy

```
./deploy.sh
```

(`deploy.sh` builds the static site, ships `assets/`, and deploys the Worker. It
passes your existing Cloudflare token through automatically.)

## What I need from you to finish wiring it

| Value | Where it goes | From |
|-------|---------------|------|
| Turnstile **Site Key** | `index.html` `data-sitekey` | dashboard (step 1) |
| Turnstile **Secret Key** | `wrangler secret put TURNSTILE_SECRET_KEY` | dashboard (step 1) |
| **Resend API key** | `wrangler secret put RESEND_API_KEY` | resend.com (step 2) |

Give me the two **public/non-secret** items (Site Key) and I can wire them in; for
the two **secrets**, either you run the `wrangler secret put` commands, or paste them
and I'll set them — they never get committed to git.
