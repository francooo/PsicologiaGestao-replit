import { getAppUrl, sendAppEmail } from "../services/email";
import { brandEmailHtml, em, escapeHtml, strong } from "./email-layout";

interface CareDispatchQuestion {
  questionText: string;
  questionType: string;
}

interface SendCareEmailParams {
  psychologistUserId: number;
  patientName: string;
  patientEmail: string;
  psychologistName: string;
  psychologistEmail: string;
  /** Name of the dispatch's company, see publicClinic */
  clinicName: string;
  subject: string;
  customMessage?: string | null;
  questions: CareDispatchQuestion[];
  responseUrl: string;
  tokenExpiresAt: Date;
  /** Clinic of the dispatch, for the e-mail history */
  companyId?: number | null;
}

export async function sendCareFormEmail(params: SendCareEmailParams): Promise<boolean> {
  try {
    const clinicName = params.clinicName;
    const firstName = params.patientName.split(" ")[0];

    const expiryStr = params.tokenExpiresAt.toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "long",
      year: "numeric",
      timeZone: "America/Sao_Paulo",
    });

    const typeLabel: Record<string, string> = {
      text: "texto curto",
      textarea: "texto livre",
      scale: "escala 1-10",
      multiple_choice: "múltipla escolha",
    };

    const clinic = escapeHtml(clinicName);
    const psychologist = escapeHtml(params.psychologistName);
    const items = params.questions.map(
      (q) =>
        `${escapeHtml(q.questionText)}<br><span style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#6b747c;">${escapeHtml(typeLabel[q.questionType] ?? q.questionType)}</span>`,
    );
    // The psychologist's own message keeps its line breaks
    const message = params.customMessage?.trim()
      ? escapeHtml(params.customMessage.trim()).replace(/\n/g, "<br>")
      : `${strong(psychologist)} preparou um breve formulário para acompanhar como você está. Leva apenas alguns minutinhos.`;

    const bodyHtml = brandEmailHtml({
      appUrl: getAppUrl(),
      title: escapeHtml(params.subject),
      preheader: `${psychologist} preparou um breve formulário de acompanhamento.`,
      label: "ACOMPANHAMENTO",
      eyebrow: clinic.toUpperCase(),
      headline: `Como você está, ${em(escapeHtml(firstName))}?`,
      paragraphs: [`Olá, ${strong(escapeHtml(firstName))}!`, message],
      list: { heading: "Perguntas do formulário", items },
      cta: { label: "Responder formulário", href: params.responseUrl },
      note: `${strong(`O link vale até ${expiryStr}.`)} Responda com tranquilidade, no seu tempo.`,
      footer: `Enviado por ${psychologist} · ${clinic}. Você recebeu este e-mail porque este endereço está cadastrado no seu atendimento.`,
    });

    // Sent from the system's address in the psychologist's name; replies go to her own e-mail
    return await sendAppEmail({
      to: params.patientEmail,
      subject: params.subject,
      html: bodyHtml,
      fromName: params.psychologistName,
      replyTo: params.psychologistEmail || undefined,
      kind: "care_form",
      companyId: params.companyId,
    });
  } catch (error) {
    console.error("sendCareFormEmail error:", error);
    return false;
  }
}
