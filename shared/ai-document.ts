import type { DocNode, DocumentFieldKey } from "./document-content";

// Documentos escritos pela IA (fase 2): the three kinds, what the psychologist tells the AI, and how
// the AI's sections become the editor's JSON (with the automatic fields of the patient's record).
// The signature (name, title, CRP and line) is added by the print layout, as in every document.

export const AI_DOCUMENT_KINDS = ["relatorio", "encaminhamento", "material"] as const;
export type AiDocumentKind = (typeof AI_DOCUMENT_KINDS)[number];

export const AI_TEMPLATE_PREFIX = "ai_";
export const aiTemplateKey = (kind: AiDocumentKind) => `${AI_TEMPLATE_PREFIX}${kind}`;
export const isAiTemplateKey = (key: string | null | undefined) => !!key && key.startsWith(AI_TEMPLATE_PREFIX);

export const AI_DOCUMENT_INFO: Record<AiDocumentKind, { title: string; description: string }> = {
  relatorio: {
    title: "Relatório psicológico",
    description: "Demanda, procedimento, análise e conclusão, para quem pediu o relatório.",
  },
  encaminhamento: {
    title: "Encaminhamento",
    description: "Carta curta para outro profissional, com o motivo do encaminhamento.",
  },
  material: {
    title: "Material de apoio",
    description: "Explicação ou exercício em linguagem simples para o paciente levar.",
  },
};

export const REPORT_RECIPIENTS = ["Escola", "Outro profissional de saúde", "Justiça", "O próprio paciente ou responsável", "Outro"] as const;
export const REFERRAL_PROFESSIONALS = ["Psiquiatra", "Neurologista", "Médico clínico", "Nutricionista", "Fonoaudiólogo", "Outro"] as const;
export const MATERIAL_FORMATS = [
  { value: "explicacao", label: "Explicação" },
  { value: "exercicio", label: "Exercício prático" },
  { value: "ambos", label: "Explicação e exercício" },
] as const;
export type MaterialFormat = (typeof MATERIAL_FORMATS)[number]["value"];

/** What the AI returns (already validated on the server). */
export type AiSection = { titulo: string; paragrafos: string[] };
export type AiDraft = { secoes: AiSection[]; passos?: string[]; missing: string[] };

export type AiDocumentInput =
  | { kind: "relatorio"; recipient: string; question: string }
  | { kind: "encaminhamento"; professional: string; reason: string }
  | { kind: "material"; topic: string; format: MaterialFormat };

const text = (t: string, bold = false): DocNode => (bold ? { type: "text", text: t, marks: [{ type: "bold" }] } : { type: "text", text: t });
const field = (key: DocumentFieldKey): DocNode => ({ type: "field", attrs: { key } });
const para = (inline: DocNode[], align = "justify"): DocNode => ({ type: "paragraph", attrs: { textAlign: align }, content: inline.filter((n) => n.text !== "") });
const heading = (t: string, level = 2, align = "left"): DocNode => ({ type: "heading", attrs: { level, textAlign: align }, content: [text(t)] });
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function sections(list: AiSection[], numbered: boolean, start = 1): DocNode[] {
  const out: DocNode[] = [];
  list
    .filter((s) => s.titulo.trim() || s.paragrafos.some((p) => p.trim()))
    .forEach((s, i) => {
      if (s.titulo.trim()) out.push(heading(numbered ? `${start + i}. ${clean(s.titulo)}` : clean(s.titulo)));
      for (const p of s.paragrafos) if (p.trim()) out.push(para([text(clean(p))]));
    });
  return out;
}

const dateLine = (): DocNode => para([field("hoje"), text(".")], "right");

/** The AI's sections inside the layout of each kind, with the record's automatic fields. */
export function aiDraftToDoc(input: AiDocumentInput, draft: AiDraft): DocNode {
  const content: DocNode[] = [];
  if (input.kind === "relatorio") {
    content.push(heading("RELATÓRIO PSICOLÓGICO", 1, "center"));
    content.push(heading("1. Identificação"));
    content.push(para([text("Autora: ", true), field("psicologa.nome"), text(", "), field("psicologa.titulo"), text(", CRP "), field("psicologa.crp"), text(".")]));
    content.push(para([text("Interessado(a): ", true), field("paciente.nome"), text(".")]));
    content.push(para([text("Solicitante: ", true), text(clean(input.recipient))]));
    content.push(para([text("Finalidade: ", true), text(clean(input.question))]));
    content.push(...sections(draft.secoes, true, 2));
    content.push(dateLine());
  } else if (input.kind === "encaminhamento") {
    content.push(heading("ENCAMINHAMENTO", 1, "center"));
    content.push(para([text("Ao(À) "), text(clean(input.professional), true), text(",")], "left"));
    content.push(
      para([
        text("Encaminho "),
        field("paciente.nome"),
        text(", em acompanhamento psicológico comigo, para avaliação profissional, pelos motivos descritos abaixo."),
      ]),
    );
    content.push(...sections(draft.secoes, false));
    content.push(para([text("Coloco-me à disposição para troca de informações, com a autorização do(a) paciente.")]));
    content.push(dateLine());
  } else {
    const [first, ...rest] = draft.secoes;
    content.push(heading(clean(first?.titulo || input.topic), 1, "center"));
    content.push(...sections([{ titulo: "", paragrafos: first?.paragrafos ?? [] }, ...rest], false));
    const steps = (draft.passos ?? []).map(clean).filter(Boolean);
    if (steps.length) {
      content.push(heading("Passo a passo"));
      content.push({ type: "orderedList", attrs: { start: 1 }, content: steps.map((s) => ({ type: "listItem", content: [para([text(s)], "left")] })) });
    }
    content.push(para([text("Material preparado por "), field("psicologa.nome"), text(", "), field("psicologa.titulo"), text(", CRP "), field("psicologa.crp"), text(".")], "left"));
  }
  return { type: "doc", content };
}
