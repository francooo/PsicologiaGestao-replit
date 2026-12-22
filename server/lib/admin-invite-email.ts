import { eq } from "drizzle-orm";
import { db } from "../db";
import { companies, users } from "@shared/schema";
import { getAppUrl, sendAppEmail } from "../services/email";
import { B, brandEmailHtml, em, escapeHtml } from "./email-layout";

// E-mail to someone made administrator of a clinic (new company, or added in Administradores).
// Layout: brandEmailHtml (email-layout.ts), the visual identity of every system e-mail.

// Hidden copy of every invite for the platform owner; ADMIN_INVITE_BCC overrides it ("" turns it off).
const INVITE_BCC = process.env.ADMIN_INVITE_BCC ?? "andrewsfranco93@gmail.com";

export function adminInviteEmailHtml(p: { clinicName: string; invitedBy?: string | null; email: string; hasAccount: boolean; appUrl: string }) {
  const clinic = escapeHtml(p.clinicName);
  const email = escapeHtml(p.email);
  const by = p.invitedBy ? escapeHtml(p.invitedBy) : null;
  const accessUrl = `${p.appUrl}/auth`;
  const preheader = by
    ? `${by} deu a você acesso de administrador(a) da clínica ${clinic}.`
    : `Você recebeu acesso de administrador(a) da clínica ${clinic}.`;
  const intro = by ? `<strong ${B}>${by}</strong> deu a você` : "Você recebeu";
  const howTo = p.hasAccount
    ? `Entre com a sua conta de sempre (<strong ${B}>${email}</strong>). Se você participa de mais de uma clínica, escolha <strong ${B}>${clinic}</strong> em “Trocar”, no menu.`
    : `Na tela de entrada, use <strong ${B}>Continuar com Google</strong> com a conta <strong ${B}>${email}</strong>, ou toque em <strong ${B}>Criar conta</strong> usando esse mesmo e-mail. No primeiro acesso você já entra como administrador(a) da clínica.`;

  return brandEmailHtml({
    appUrl: p.appUrl,
    title: "Seu acesso ao ConsultaPsi está pronto",
    preheader,
    eyebrow: "ACESSO DE ADMINISTRAÇÃO",
    headline: `Seu acesso ao ConsultaPsi está ${em("pronto")}.`,
    paragraphs: [`${intro} acesso de <strong ${B}>administrador(a)</strong> da clínica <strong ${B}>${clinic}</strong> no ConsultaPsi. A partir de agora você já pode acessar o sistema.`],
    list: {
      heading: "O que você pode fazer",
      items: [
        "Agenda, consultas, reuniões e reservas de salas",
        "Pacientes, psicólogas e salas da clínica",
        "Financeiro, notas fiscais e repasses",
        "Permissões da equipe e dados da clínica",
      ],
    },
    cta: { label: "Acessar o ConsultaPsi", href: accessUrl },
    note: `<strong ${B}>Como entrar:</strong> ${howTo}`,
    footer: "Você recebeu este e-mail porque foi definido(a) como administrador(a) de uma clínica no ConsultaPsi. Se não esperava por isso, pode ignorar esta mensagem.",
  });
}

/** Sends the "you are now an administrator of <clinic>" e-mail; false when it could not be sent. */
export async function sendAdminInviteEmail(p: { companyId: number; email: string; hasAccount: boolean; invitedByUserId: number }) {
  try {
    const [company] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, p.companyId));
    const [inviter] = await db.select({ fullName: users.fullName }).from(users).where(eq(users.id, p.invitedByUserId));
    const clinicName = company?.name ?? "sua clínica";
    return await sendAppEmail({
      to: p.email,
      bcc: INVITE_BCC && INVITE_BCC.toLowerCase() !== p.email.toLowerCase() ? INVITE_BCC : undefined,
      subject: `Seu acesso de administração à ${clinicName} no ConsultaPsi`,
      html: adminInviteEmailHtml({ clinicName, invitedBy: inviter?.fullName, email: p.email, hasAccount: p.hasAccount, appUrl: getAppUrl() }),
      kind: "admin_invite",
      companyId: p.companyId,
    });
  } catch (error) {
    console.error("sendAdminInviteEmail error:", error);
    return false;
  }
}
