import { Resend } from 'resend';
import nodemailer, { type Transporter } from 'nodemailer';
import { User, emailLog, type EmailKind } from '@shared/schema';
import { db } from '../db';
import { brandEmailHtml, em, escapeHtml, strong } from '../lib/email-layout';

// Initialize Resend with API key
if (!process.env.RESEND_API_KEY) {
  console.warn('RESEND_API_KEY not set. Password recovery emails will not be sent.');
}
const resend = new Resend(process.env.RESEND_API_KEY);

// Sender of the system's e-mails. onboarding@resend.dev only delivers to the Resend account owner:
// set EMAIL_FROM to an address on a domain verified at resend.com/domains to reach anyone.
const EMAIL_FROM = process.env.EMAIL_FROM || 'ConsultaPsi <onboarding@resend.dev>';

// Without a domain of our own: a Gmail account dedicated to the system (SMTP_USER) with an
// app password (SMTP_PASS). When both are set, every e-mail goes through it instead of Resend.
const smtpConfigured = () => !!(process.env.SMTP_USER && process.env.SMTP_PASS);
let smtp: Transporter | null = null;
const smtpTransport = () =>
  (smtp ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  }));

/** "andrews@gmail.com" → "and***@gmail.com" (each address of a comma-separated list). */
export function maskEmail(to: string) {
  return to
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) => {
      const at = a.lastIndexOf('@');
      if (at < 1) return '***';
      return `${a.slice(0, Math.min(3, at))}***${a.slice(at)}`;
    })
    .join(', ');
}

/** Failure reason for the history: short, and without any e-mail address in it. */
const errorText = (error: unknown) => {
  const raw = error instanceof Error ? error.message : typeof error === 'object' && error ? String((error as any).message ?? JSON.stringify(error)) : String(error);
  return raw.replace(/[^\s<>"'@,;:]+@[^\s<>"',;:]+/g, (a) => maskEmail(a)).slice(0, 300);
};

/** One row of the e-mail history; never breaks the send. */
async function recordEmail(row: { kind: EmailKind; companyId?: number | null; to: string; provider: string; ok: boolean; error?: unknown }) {
  try {
    await db.insert(emailLog).values({
      kind: row.kind,
      companyId: row.companyId ?? null,
      recipient: maskEmail(row.to),
      provider: row.provider,
      status: row.ok ? 'sent' : 'failed',
      error: row.ok ? null : errorText(row.error ?? 'Falha sem detalhe'),
    });
  } catch (error) {
    console.error('email history: could not record the send:', error);
  }
}

/** Sends one HTML e-mail (Gmail SMTP when configured, otherwise Resend) and records it in the history; returns false (and logs) when it could not be sent. */
export async function sendAppEmail(params: {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  fromName?: string;
  bcc?: string;
  /** What the e-mail is, for the history (painel → E-mails) */
  kind?: EmailKind;
  companyId?: number | null;
}) {
  const kind = params.kind ?? 'other';
  if (smtpConfigured()) {
    try {
      await smtpTransport().sendMail({
        from: { name: params.fromName || 'ConsultaPsi', address: process.env.SMTP_USER! },
        to: params.to,
        subject: params.subject,
        html: params.html,
        replyTo: params.replyTo,
        bcc: params.bcc,
      });
      await recordEmail({ kind, companyId: params.companyId, to: params.to, provider: 'gmail', ok: true });
      return true;
    } catch (error) {
      console.error('sendAppEmail: SMTP refused the e-mail:', errorText(error));
      await recordEmail({ kind, companyId: params.companyId, to: params.to, provider: 'gmail', ok: false, error });
      return false;
    }
  }

  const from = params.fromName ? `${params.fromName} <${EMAIL_FROM.match(/<(.+)>/)?.[1] ?? EMAIL_FROM}>` : EMAIL_FROM;
  try {
    const { error } = await resend.emails.send({
      from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
      replyTo: params.replyTo,
      bcc: params.bcc ? [params.bcc] : undefined,
    });
    if (error) {
      console.error('sendAppEmail: Resend refused the e-mail:', errorText(error));
      await recordEmail({ kind, companyId: params.companyId, to: params.to, provider: 'resend', ok: false, error });
      return false;
    }
    await recordEmail({ kind, companyId: params.companyId, to: params.to, provider: 'resend', ok: true });
    return true;
  } catch (error) {
    console.error('sendAppEmail error:', errorText(error));
    await recordEmail({ kind, companyId: params.companyId, to: params.to, provider: 'resend', ok: false, error });
    return false;
  }
}

// Get the public URL for the application
export const getAppUrl = () => {
  // First check for explicitly set APP_URL / BASE_URL
  if (process.env.APP_URL || process.env.BASE_URL) {
    return (process.env.APP_URL || process.env.BASE_URL)!.replace(/\/+$/, '');
  }
  // Production domain Vercel exposes to every deployment
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  // Use Replit's dev domain if available
  if (process.env.REPLIT_DEV_DOMAIN) {
    return `https://${process.env.REPLIT_DEV_DOMAIN}`;
  }
  // Fallback for local development
  return 'http://localhost:5000';
};

/** "Esqueci minha senha": link valid for 1 hour. Throws when the e-mail could not be sent. */
export const sendPasswordResetEmail = async (user: User, resetToken: string) => {
  if (!user.email || !user.email.includes('@')) throw new Error('Email do usuário inválido');

  const appUrl = getAppUrl();
  const resetLink = `${appUrl}/reset-password?token=${resetToken}`;
  const firstName = escapeHtml(user.fullName.trim().split(/\s+/)[0] || '');
  const html = brandEmailHtml({
    appUrl,
    title: 'Recuperação de senha',
    preheader: 'Use o link para criar uma nova senha no ConsultaPsi. Ele vale por 1 hora.',
    label: 'SEGURANÇA',
    eyebrow: 'RECUPERAÇÃO DE SENHA',
    headline: `Vamos criar uma ${em('nova senha')}.`,
    paragraphs: [
      `Olá${firstName ? `, ${strong(firstName)}` : ''}! Recebemos um pedido para redefinir a senha da sua conta no ConsultaPsi.`,
      'Toque no botão abaixo e escolha uma nova senha.',
    ],
    cta: { label: 'Redefinir minha senha', href: resetLink },
    note: `${strong('O link vale por 1 hora')} e só pode ser usado uma vez. Se você não pediu a troca, ignore este e-mail: sua senha continua a mesma.`,
    footer: 'Você recebeu este e-mail porque alguém pediu a recuperação de senha desta conta no ConsultaPsi.',
  });

  const sent = await sendAppEmail({ to: user.email, subject: 'Recuperação de senha - ConsultaPsi', html, kind: 'password_reset' });
  if (!sent) throw new Error('Falha no envio do e-mail de recuperação');
  console.log(`Recuperação de senha: e-mail enviado (usuário ${user.id})`);
};
