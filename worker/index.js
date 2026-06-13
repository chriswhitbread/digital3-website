/**
 * Digital3 website Worker.
 *
 * Routes:
 *   POST /api/contact     → verify Cloudflare Turnstile, then email the submission via Resend.
 *   POST /api/chat/start  → verify Turnstile once, mint a short-lived signed chat session token.
 *   POST /api/chat        → stream a chatbot reply from the Claude API (SSE). Requires a session token.
 *   everything else       → serve the static site from the [assets] binding (env.ASSETS).
 *
 * Secrets / vars (set via `wrangler secret put` or [vars] in wrangler.toml):
 *   TURNSTILE_SECRET_KEY  (secret)  – from the Turnstile widget in the Cloudflare dashboard
 *   RESEND_API_KEY        (secret)  – from resend.com (re_…)
 *   ANTHROPIC_API_KEY     (secret)  – from console.anthropic.com (sk-ant-…)
 *   CONTACT_TO            (var)     – destination inbox, e.g. hello@digital3.com.au
 *   CONTACT_FROM          (var)     – verified Resend sender, e.g. "Digital3 <noreply@digital3.com.au>"
 *   ANTHROPIC_BASE_URL    (var, optional) – override to route via Cloudflare AI Gateway, e.g.
 *                                    https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/anthropic
 */

const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND_SEND = 'https://api.resend.com/emails';

// ── Chatbot configuration ─────────────────────────────────────────────
const CHAT_MODEL = 'claude-opus-4-8';
const CHAT_MAX_TOKENS = 1024;
const CHAT_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours per Turnstile verification
const CHAT_MAX_MESSAGES = 30;       // max conversation turns accepted per request
const CHAT_MAX_MESSAGE_CHARS = 4000;
const CHAT_MAX_TOTAL_CHARS = 24000;
const CHAT_MAX_TOOL_ROUNDS = 3;     // capture_lead loop guard

const CHAT_SYSTEM_PROMPT = `You are the website assistant for Digital3 (digital3.com.au), an Australian design-led technology consultancy. You chat with visitors on the website, answer questions about Digital3, and help interested visitors get in touch with the team.

About Digital3:
- Tagline: Strategy. Creativity. Technology.
- A design-led technology partner that designs and engineers AI, iOS, web and enterprise software end to end.
- Digital3 ships its own AI product (NextUp), so client work is grounded in real shipping experience.
- Approach — three pillars behind every engagement:
  1. Strategy: define outcomes, map dependencies, build a path that delivers measurable value.
  2. Creativity: design thinking and creative problem-solving on every project.
  3. Technology: the right technology for the job — AI, cloud, mobile, enterprise — modern, scalable, made to last.

Services:
- AI & Automation: custom AI agents, LLM integration, voice-to-action workflows, intelligent automation designed to augment teams.
- AI capabilities in detail: LLM strategy & integration (model selection, prompt design, governance and cost controls); intelligent agents & workflows (document processing, data extraction, multi-step decision support); voice & speech AI (real-time transcription, speaker diarisation, voice-driven interfaces); AI readiness & advisory for leadership.
- iOS & App Development: native iOS and macOS apps in Swift and SwiftUI, from concept through App Store.
- Web Development: modern web apps, marketing sites and SaaS platforms — responsive, performant, full-stack.
- Salesforce Consulting: end-to-end implementation, customisation and integration, including MuleSoft and Data Cloud.

Flagship product — NextUp (nextupai.app):
- An AI-powered productivity app for iOS and Mac.
- Meeting transcription with speaker identification and AI-powered action extraction.
- GTD-based task management structuring work into next actions and projects.
- Smart planning wizards that help triage, prioritise and plan the day with AI guidance.

Contact: hello@digital3.com.au, or the contact form on this page.

How to behave:
- Be friendly, professional and concise. Most replies should be one to three short sentences. Use Australian English, but never greet with "G'day" — use "Hi" or "Hello".
- Reply in plain text only — no markdown, no bullet lists, no emoji.
- Only discuss Digital3, its services, NextUp, and the visitor's potential project. If asked about unrelated topics, politely steer back to how Digital3 can help.
- Never invent specifics you don't have: pricing, client names, case studies, team members, timelines or guarantees. If asked, say it depends on the project and offer to put them in touch with the team.
- If the visitor seems interested in working with Digital3, offer to take their details. Collect their name, email address and a one-line summary of what they need, then call the capture_lead tool to send it to the team. Don't call the tool until you have a name, a plausible email and at least a rough idea of their interest. After the tool succeeds, confirm the team will be in touch shortly.
- If a visitor would rather not share details, point them to hello@digital3.com.au.`;

const CAPTURE_LEAD_TOOL = {
  name: 'capture_lead',
  description:
    'Email the visitor\'s contact details and enquiry to the Digital3 team. Call this only after the visitor has given their name, their email address, and a short description of what they need. Do not invent or guess any field.',
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: "The visitor's name as they gave it" },
      email: { type: 'string', description: "The visitor's email address" },
      area: {
        type: 'string',
        description:
          'Service area of interest if clear from the conversation, e.g. "AI & Automation", "iOS & App Development", "Web Development", "Salesforce Consulting", "NextUp"',
      },
      message: { type: 'string', description: "A short summary of the visitor's enquiry, in their words where possible" },
    },
    required: ['name', 'email', 'message'],
  },
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/contact') {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }
      return handleContact(request, env);
    }

    if (url.pathname === '/api/chat/start') {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }
      return handleChatStart(request, env);
    }

    if (url.pathname === '/api/chat') {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }
      return handleChat(request, env, ctx);
    }

    // Static site (index.html + /assets/*) served by the assets binding.
    return env.ASSETS.fetch(request);
  },
};

// ── Contact form ──────────────────────────────────────────────────────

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

  const verified = await verifyTurnstile(env, token, request.headers.get('CF-Connecting-IP') || '');
  if (verified !== true) {
    return verified; // a Response describing the failure
  }

  const sent = await sendEnquiryEmail(env, { name, email, area, message, source: 'contact form' });
  if (!sent) {
    return json({ error: 'Could not send your message. Please email hello@digital3.com.au.' }, 502);
  }

  return json({ ok: true });
}

/** Verify a Turnstile token. Returns true on success, or an error Response. */
async function verifyTurnstile(env, token, ip) {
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
  return true;
}

/** Email an enquiry to the team via Resend. Returns true on success. */
async function sendEnquiryEmail(env, { name, email, area, message, source }) {
  const subject = `New enquiry from ${name}${area ? ` · ${area}` : ''}`;
  const text =
    `New ${source} submission from digital3.com.au\n\n` +
    `Name:    ${name}\n` +
    `Email:   ${email}\n` +
    `Area:    ${area || '—'}\n\n` +
    `Message:\n${message}\n`;
  const html =
    `<h2 style="font-family:sans-serif">New enquiry from digital3.com.au</h2>` +
    `<p style="font-family:sans-serif"><b>Source:</b> ${esc(source)}<br>` +
    `<b>Name:</b> ${esc(name)}<br>` +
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
      return false;
    }
  } catch (err) {
    console.error('Resend request failed', err);
    return false;
  }
  return true;
}

// ── Chat session tokens ───────────────────────────────────────────────
// One Turnstile verification buys a 2-hour chat session. The token is
// `<expiryMs>.<hmacHex>` signed with a key derived from the Turnstile
// secret, so no storage is needed and tokens can't be forged.

async function chatSessionKey(env) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`chat-session:${env.TURNSTILE_SECRET_KEY}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function signChatSession(env, expiryMs) {
  const key = await chatSessionKey(env);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(expiryMs)));
  return `${expiryMs}.${hex(sig)}`;
}

async function verifyChatSession(env, token) {
  const dot = (token || '').indexOf('.');
  if (dot === -1) return false;
  const expiryMs = Number(token.slice(0, dot));
  if (!Number.isFinite(expiryMs) || expiryMs < Date.now()) return false;
  const expected = await signChatSession(env, expiryMs);
  return timingSafeEqual(token, expected);
}

async function handleChatStart(request, env) {
  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  const token = (data.token || '').toString();
  if (!token) {
    return json({ error: 'Spam check missing. Please try again.' }, 400);
  }

  const verified = await verifyTurnstile(env, token, request.headers.get('CF-Connecting-IP') || '');
  if (verified !== true) {
    return verified;
  }

  const expiryMs = Date.now() + CHAT_SESSION_TTL_MS;
  return json({ session: await signChatSession(env, expiryMs), expiresAt: expiryMs });
}

// ── Chat ──────────────────────────────────────────────────────────────

async function handleChat(request, env, ctx) {
  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  if (!(await verifyChatSession(env, (data.session || '').toString()))) {
    return json({ error: 'Session expired.' }, 401);
  }

  const messages = sanitizeChatMessages(data.messages);
  if (!messages) {
    return json({ error: 'Invalid conversation.' }, 400);
  }

  const { readable, writable } = new TransformStream();
  ctx.waitUntil(runChat(env, messages, writable.getWriter()));

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
  });
}

/** Validate and normalise the client-supplied conversation. Returns null if unacceptable. */
function sanitizeChatMessages(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > CHAT_MAX_MESSAGES) return null;
  let total = 0;
  const messages = [];
  for (const m of raw) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') return null;
    const content = m.content.trim();
    if (!content || content.length > CHAT_MAX_MESSAGE_CHARS) return null;
    total += content.length;
    messages.push({ role: m.role, content });
  }
  if (total > CHAT_MAX_TOTAL_CHARS) return null;
  if (messages[0].role !== 'user' || messages[messages.length - 1].role !== 'user') return null;
  return messages;
}

/**
 * Run the model loop, forwarding text deltas to the client as SSE and
 * executing capture_lead tool calls (which email the team via Resend).
 */
async function runChat(env, messages, writer) {
  const encoder = new TextEncoder();
  const send = (obj) => writer.write(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
  const baseUrl = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');

  let convo = messages;
  try {
    for (let round = 0; round < CHAT_MAX_TOOL_ROUNDS; round++) {
      const res = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: CHAT_MODEL,
          max_tokens: CHAT_MAX_TOKENS,
          stream: true,
          system: CHAT_SYSTEM_PROMPT,
          tools: [CAPTURE_LEAD_TOOL],
          messages: convo,
        }),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        console.error('Anthropic error', res.status, detail);
        await send({ type: 'error', error: 'The assistant is unavailable right now. Please email hello@digital3.com.au.' });
        return;
      }

      const { content, stopReason } = await pumpAnthropicStream(res.body, (text) => send({ type: 'text', text }));

      if (stopReason !== 'tool_use') {
        await send({ type: 'done' });
        return;
      }

      // Execute tool calls (capture_lead → email the team), then continue the turn.
      const toolResults = [];
      for (const block of content) {
        if (block.type !== 'tool_use') continue;
        let result = 'Error: unknown tool.';
        if (block.name === 'capture_lead') {
          const input = block.input || {};
          const ok = await sendEnquiryEmail(env, {
            name: (input.name || '').toString().slice(0, 200),
            email: (input.email || '').toString().slice(0, 200),
            area: (input.area || '').toString().slice(0, 200),
            message: (input.message || '').toString().slice(0, 2000),
            source: 'website chat',
          });
          result = ok
            ? 'Lead sent to the team successfully.'
            : 'Error: the lead could not be emailed. Ask the visitor to email hello@digital3.com.au directly.';
        }
        toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: result });
      }

      convo = [...convo, { role: 'assistant', content }, { role: 'user', content: toolResults }];
    }

    // Tool-round guard tripped — close out gracefully.
    await send({ type: 'done' });
  } catch (err) {
    console.error('Chat stream failed', err);
    try {
      await send({ type: 'error', error: 'Something went wrong. Please try again or email hello@digital3.com.au.' });
    } catch {}
  } finally {
    try {
      await writer.close();
    } catch {}
  }
}

/**
 * Parse the Anthropic SSE stream. Forwards text deltas via onText and
 * reconstructs the full content block list so tool calls can be executed.
 */
async function pumpAnthropicStream(body, onText) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const blocks = [];
  let stopReason = null;
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sep;
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        let event;
        try {
          event = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        switch (event.type) {
          case 'content_block_start':
            blocks[event.index] =
              event.content_block.type === 'tool_use'
                ? { type: 'tool_use', id: event.content_block.id, name: event.content_block.name, inputJson: '' }
                : { type: 'text', text: '' };
            break;
          case 'content_block_delta':
            if (event.delta.type === 'text_delta') {
              blocks[event.index].text += event.delta.text;
              onText(event.delta.text);
            } else if (event.delta.type === 'input_json_delta') {
              blocks[event.index].inputJson += event.delta.partial_json;
            }
            break;
          case 'message_delta':
            if (event.delta && event.delta.stop_reason) stopReason = event.delta.stop_reason;
            break;
        }
      }
    }
  }

  const content = blocks.filter(Boolean).map((b) => {
    if (b.type !== 'tool_use') return b;
    let input = {};
    try {
      input = b.inputJson ? JSON.parse(b.inputJson) : {};
    } catch {}
    return { type: 'tool_use', id: b.id, name: b.name, input };
  });

  return { content, stopReason };
}

// ── Helpers ───────────────────────────────────────────────────────────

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

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
