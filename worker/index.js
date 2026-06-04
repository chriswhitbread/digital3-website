/**
 * Digital3 website Worker.
 *
 * Routes:
 *   POST /api/contact  → verify Cloudflare Turnstile, then email the submission via Resend.
 *   everything else    → serve the static site from the [assets] binding (env.ASSETS).
 *
 * Secrets / vars (set via `wrangler secret put` or [vars] in wrangler.toml):
 *   TURNSTILE_SECRET_KEY  (secret)  – from the Turnstile widget in the Cloudflare dashboard
 *   RESEND_API_KEY        (secret)  – from resend.com (re_…)
 *   CONTACT_TO            (var)     – destination inbox, e.g. hello@digital3.com.au
 *   CONTACT_FROM          (var)     – verified Resend sender, e.g. "Digital3 <noreply@digital3.com.au>"
 */

const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND_SEND = 'https://api.resend.com/emails';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/contact') {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }
      return handleContact(request, env);
    }

    // Static site (index.html + /assets/*) served by the assets binding.
    return env.ASSETS.fetch(request);
  },
};

async function handleContact(request, env) {
  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  const name = (data.name || '').toString().trim();
  const email = (data.email || '').toString().trim();
  const area = (data.area || '').toString().trim();
  const message = (data.message || '').toString().trim();
  const token = (data.token || '').toString();

  // Basic validation (the browser already checks, but never trust the client).
  if (!name || !email || !message) {
    return json({ error: 'Please include your name, email and a message.' }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Please use a valid email address.' }, 400);
  }
  if (!token) {
    return json({ error: 'Spam check missing. Please try again.' }, 400);
  }

  // 1) Verify the Turnstile token server-side.
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const verifyBody = new FormData();
  verifyBody.append('secret', env.TURNSTILE_SECRET_KEY);
  verifyBody.append('response', token);
  if (ip) verifyBody.append('remoteip', ip);

  let outcome;
  try {
    const verifyRes = await fetch(TURNSTILE_VERIFY, { method: 'POST', body: verifyBody });
    outcome = await verifyRes.json();
  } catch {
    return json({ error: 'Could not verify the spam check. Please try again.' }, 502);
  }
  if (!outcome.success) {
    return json({ error: 'Spam check failed. Please try again.' }, 403);
  }

  // 2) Email the submission via Resend.
  const subject = `New enquiry from ${name}${area ? ` · ${area}` : ''}`;
  const text =
    `New contact form submission from digital3.com.au\n\n` +
    `Name:    ${name}\n` +
    `Email:   ${email}\n` +
    `Area:    ${area || '—'}\n\n` +
    `Message:\n${message}\n`;
  const html =
    `<h2 style="font-family:sans-serif">New enquiry from digital3.com.au</h2>` +
    `<p style="font-family:sans-serif"><b>Name:</b> ${esc(name)}<br>` +
    `<b>Email:</b> <a href="mailto:${esc(email)}">${esc(email)}</a><br>` +
    `<b>Area:</b> ${esc(area) || '—'}</p>` +
    `<p style="font-family:sans-serif;white-space:pre-wrap"><b>Message:</b><br>${esc(message)}</p>`;

  try {
    const sendRes = await fetch(RESEND_SEND, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.CONTACT_FROM,
        to: [env.CONTACT_TO],
        reply_to: email,
        subject,
        text,
        html,
      }),
    });
    if (!sendRes.ok) {
      const detail = await sendRes.text().catch(() => '');
      console.error('Resend error', sendRes.status, detail);
      return json({ error: 'Could not send your message. Please email hello@digital3.com.au.' }, 502);
    }
  } catch (err) {
    console.error('Resend request failed', err);
    return json({ error: 'Could not send your message. Please email hello@digital3.com.au.' }, 502);
  }

  return json({ ok: true });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Minimal HTML escaping for values interpolated into the email body.
function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
