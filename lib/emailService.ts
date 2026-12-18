/**
 * lib/emailService.ts — Central email transport for the Zid BD platform.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every automated platform email (seller welcome, admin notifications,
 * broadcasts, automation triggers, OTPs) goes through one barrel so the From /
 * Reply-To identity and the provider fallback chain are consistent and every
 * delivery attempt produces one greppable log line.
 *
 * PROVIDER PRIORITY
 * -----------------
 *   1. Gmail SMTP via Nodemailer — `SMTP_EMAIL` (the sender account) and
 *      `SMTP_PASS` (Gmail 16-character App Password). `service: 'gmail'` is
 *      used so no host/port configuration is required.
 *   2. Resend HTTP API           — `RESEND_API_KEY` / `RESEND_KEY`
 *   3. Generic SMTP via Nodemailer — `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS`
 *
 * OFFICIAL SUPPORT IDENTITY
 * -------------------------
 * Automated platform mail is sent FROM the official support inbox
 * (`zidsaasbd.support@gmail.com`, overridable with `SUPPORT_EMAIL`) and the
 * Reply-To points at the same inbox, so replies from sellers land in the
 * platform support mailbox. This address is NEVER exposed on individual
 * merchant storefronts — only on Marketplace / Seller Account / Admin surfaces
 * and in these automated emails.
 *
 * RESILIENCE
 * ----------
 * No password or secret is ever hardcoded. When no provider is configured the
 * caller receives a structured `{ ok: false, delivered: false, error }` result
 * (and a clear warning is logged) instead of a throw — a missing mail setup
 * must never crash signup or an admin notification.
 */

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendEmailOptions {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  /** Reply-to address, when the platform operator wants replies elsewhere. */
  replyTo?: string;
  attachments?: EmailAttachment[];
}

export interface EmailDeliveryResult {
  ok: boolean;
  delivered: boolean;
  provider?: string;
  error?: string;
  /** Non-fatal diagnostics (e.g. provider rejection reason) for log hunting. */
  detail?: string;
}

/** Official platform support inbox — used as the From / Reply-To identity. */
export const OFFICIAL_SUPPORT_EMAIL = 'zidsaasbd.support@gmail.com';

const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Normalise + validate the recipient list so one bad row never blocks the batch. */
function normalizeRecipients(to: string | string[] | undefined | null): string[] {
  if (!to) return [];
  const list = Array.isArray(to) ? to : [to];
  return list
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .filter((value) => EMAIL_ADDRESS_RE.test(value));
}

const env = (key: string): string => String(process.env[key] || '').trim();

/** The sender account for Gmail SMTP — `SMTP_EMAIL`, else the official support inbox. */
export function gmailSenderEmail(): string {
  const explicit = env('SMTP_EMAIL');
  if (explicit && EMAIL_ADDRESS_RE.test(explicit)) return explicit;
  return OFFICIAL_SUPPORT_EMAIL;
}

/**
 * The From header, formatted with a friendly display name.
 *
 * When Gmail SMTP is configured (SMTP_EMAIL / SMTP_PASS) the From is ALWAYS
 * the sender account (the official support inbox, `zidsaasbd.support@gmail.com`)
 * — Gmail rejects a spoofed From that does not match the authenticated user.
 * Without Gmail SMTP, an explicit SMTP_FROM / RESEND_FROM is honoured.
 */
export function platformFromAddress(): string {
  const gmailConfigured = Boolean(env('SMTP_EMAIL') && env('SMTP_PASS'));
  if (gmailConfigured) return `Zid SaaS BD <${gmailSenderEmail()}>`;
  const explicitFrom = env('SMTP_FROM') || env('RESEND_FROM');
  if (explicitFrom) return explicitFrom;
  return `Zid SaaS BD <${gmailSenderEmail()}>`;
}

/** The Reply-To header — replies always route to the official support inbox. */
export function platformReplyToAddress(): string {
  return env('SUPPORT_EMAIL') || OFFICIAL_SUPPORT_EMAIL;
}

/**
 * Whether ANY email provider is configured. Used to warn loudly, and to tell
 * the admin UI whether the notification's email leg can actually deliver.
 */
export function isEmailConfigured(): boolean {
  const hasGmail = Boolean(env('SMTP_EMAIL') && env('SMTP_PASS'));
  const hasResend = Boolean(
    process.env.RESEND_API_KEY || process.env.RESEND_KEY || process.env.VITE_RESEND_API_KEY
  );
  const hasSmtp = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
  return hasGmail || hasResend || hasSmtp;
}

type NodemailerModule = typeof import('nodemailer');
let cachedNodemailer: NodemailerModule | null = null;

/** Lazily load nodemailer; tolerates both CJS default and interop shapes. */
async function loadNodemailer(): Promise<NodemailerModule | null> {
  if (cachedNodemailer) return cachedNodemailer;
  try {
    const mod: any = await import('nodemailer');
    cachedNodemailer = (mod?.default || mod) as NodemailerModule;
    return cachedNodemailer;
  } catch (err: any) {
    console.error('[Email] Failed to load nodemailer:', err?.message || err);
    return null;
  }
}

/**
 * Send a transactional email through the first configured provider:
 * Gmail SMTP (SMTP_EMAIL / SMTP_PASS) → Resend → generic SMTP.
 * Never throws — callers decide how to surface failure in their response.
 */
export async function sendEmail(options: SendEmailOptions): Promise<EmailDeliveryResult> {
  const recipients = normalizeRecipients(options.to);
  if (recipients.length === 0) {
    return { ok: false, delivered: false, error: 'No valid recipient email address was provided.' };
  }
  if (!options.subject || !String(options.subject).trim()) {
    return { ok: false, delivered: false, error: 'An email subject is required.' };
  }

  const from = platformFromAddress();
  const replyTo = options.replyTo || platformReplyToAddress();
  const subject = String(options.subject).trim();
  const text =
    options.text ||
    (options.html ? String(options.html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '');
  const logPrefix = `[Email] to=${recipients.join(',')} subject="${subject}"`;

  // ── 1. Gmail SMTP via Nodemailer (SMTP_EMAIL + SMTP_PASS) ────────────────
  const gmailEmail = env('SMTP_EMAIL');
  const gmailPass = env('SMTP_PASS');
  if (gmailEmail && gmailPass) {
    const nodemailer = await loadNodemailer();
    if (nodemailer) {
      try {
        const transport = nodemailer.createTransport({
          service: 'gmail',
          auth: { user: gmailEmail, pass: gmailPass },
        });
        await transport.sendMail({
          from,
          to: recipients,
          subject,
          text: text || undefined,
          html: options.html || undefined,
          replyTo,
          attachments: options.attachments?.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
          })),
        });
        console.log(`${logPrefix} ✅ DELIVERED via Gmail SMTP (Nodemailer)`);
        return { ok: true, delivered: true, provider: 'Gmail SMTP (Nodemailer)' };
      } catch (err: any) {
        console.error(`${logPrefix} ❌ Gmail SMTP dispatch error: ${err?.message || err}`);
      }
    }
  } else if (!gmailEmail || !gmailPass) {
    console.warn(
      `${logPrefix} ⚠️ SMTP_EMAIL / SMTP_PASS not fully set — skipping Gmail SMTP provider.`
    );
  }

  // ── 2. Resend HTTP API ────────────────────────────────────────────────────
  const resendApiKey =
    process.env.RESEND_API_KEY || process.env.RESEND_KEY || process.env.VITE_RESEND_API_KEY;
  if (resendApiKey) {
    try {
      // `RESEND_API_BASE` lets a test/staging environment point at a local
      // mock; production keeps the real Resend host.
      const resendBase = (process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/$/, '');
      const res = await fetch(`${resendBase}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: recipients,
          subject,
          html: options.html || undefined,
          text: text || undefined,
          reply_to: replyTo,
          attachments: options.attachments?.map((a) => ({
            filename: a.filename,
            content: a.content.toString('base64'),
            content_type: a.contentType,
          })),
        }),
      });
      if (res.ok) {
        const data: any = await res.json().catch(() => ({}));
        const provider = data?.id ? `Resend (${data.id})` : 'Resend';
        console.log(`${logPrefix} ✅ DELIVERED via ${provider}`);
        return { ok: true, delivered: true, provider };
      }
      const errText = await res.text().catch(() => '');
      console.error(`${logPrefix} ❌ Resend rejected (${res.status}): ${errText.slice(0, 300)}`);
    } catch (err: any) {
      console.error(`${logPrefix} ❌ Resend exception: ${err?.message || err}`);
    }
  } else {
    console.warn(`${logPrefix} ⚠️ RESEND_API_KEY not set — skipping Resend provider.`);
  }

  // ── 3. Generic SMTP / Nodemailer fallback ────────────────────────────────
  if (process.env.SMTP_HOST && process.env.SMTP_USER) {
    const nodemailer = await loadNodemailer();
    if (nodemailer) {
      try {
        const transport = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT) || 587,
          secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' },
        });
        await transport.sendMail({
          from,
          to: recipients,
          subject,
          text: text || undefined,
          html: options.html || undefined,
          replyTo,
          attachments: options.attachments?.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
          })),
        });
        console.log(`${logPrefix} ✅ DELIVERED via SMTP / NodeMailer`);
        return { ok: true, delivered: true, provider: 'SMTP / NodeMailer' };
      } catch (err: any) {
        console.error(`${logPrefix} ❌ SMTP dispatch error: ${err?.message || err}`);
      }
    }
  } else {
    console.warn(`${logPrefix} ⚠️ SMTP_HOST/SMTP_USER not set — skipping generic SMTP provider.`);
  }

  const error = isEmailConfigured()
    ? 'All configured email providers failed to deliver this message.'
    : 'No email provider is configured. Set SMTP_EMAIL / SMTP_PASS (Gmail App Password), or RESEND_API_KEY, or SMTP_HOST / SMTP_USER / SMTP_PASS.';
  console.error(`${logPrefix} ❌ NOT DELIVERED — ${error}`);
  return { ok: false, delivered: false, error };
}

// ── Branded HTML template ────────────────────────────────────────────────────

/**
 * Wrap message content in the platform's dark-gold brand shell so automated
 * emails (welcome, broadcasts, notifications) look like the product, not like
 * a system notification from a stranger.
 */
export function buildBrandedEmailHtml(options: {
  heading: string;
  bodyHtml: string;
  actionUrl?: string | null;
  actionLabel?: string;
  footerNote?: string;
}): string {
  const actionBlock = options.actionUrl
    ? `<div style="margin:28px 0 8px;">
           <a href="${String(options.actionUrl)}"
              style="display:inline-block;background:#D4AF37;color:#0b1020;font-weight:700;
                     padding:12px 28px;border-radius:10px;text-decoration:none;font-size:14px;">
             ${options.actionLabel || 'Open Dashboard'}
           </a>
         </div>`
    : '';
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0b1020;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:620px;margin:0 auto;padding:32px 16px;">
    <div style="background:#111726;border:1px solid #2E3852;border-radius:16px;overflow:hidden;">
      <div style="padding:24px 32px;border-bottom:1px solid #2E3852;">
        <span style="font-size:20px;font-weight:900;color:#D4AF37;letter-spacing:1px;">ZID BD</span>
        <span style="font-size:11px;color:#64748b;margin-left:8px;">Merchant Platform</span>
      </div>
      <div style="padding:32px;">
        <h1 style="margin:0 0 16px;font-size:22px;color:#ffffff;">${options.heading}</h1>
        <div style="font-size:15px;line-height:1.7;color:#cbd5e1;">${options.bodyHtml}</div>
        ${actionBlock}
      </div>
      <div style="padding:16px 32px;border-top:1px solid #2E3852;">
        <p style="margin:0;font-size:11px;color:#64748b;">
          ${options.footerNote || 'You are receiving this because you are a Zid BD merchant.'}
        </p>
        <p style="margin:8px 0 0;font-size:11px;color:#64748b;">
          Platform support: <a href="mailto:${platformReplyToAddress()}" style="color:#D4AF37;text-decoration:none;">${platformReplyToAddress()}</a>
        </p>
      </div>
    </div>
    <p style="text-align:center;font-size:10px;color:#475569;margin-top:16px;">
      © ${new Date().getFullYear()} Zid SaaS BD · Automated platform message
    </p>
  </div>
</body>
</html>`;
}

/** Escape user-provided text before it is interpolated into the HTML template. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Turn plain-text paragraphs into <p> blocks for the branded template. */
export function paragraphsFromText(text: string): string {
  return String(text || '')
    .split(/\n{2,}|\r\n\r\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');
}

export default {
  sendEmail,
  isEmailConfigured,
  platformFromAddress,
  platformReplyToAddress,
  gmailSenderEmail,
  OFFICIAL_SUPPORT_EMAIL,
  buildBrandedEmailHtml,
  escapeHtml,
  paragraphsFromText,
};
