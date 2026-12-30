import { z } from "zod";
import { groq, GROQ_TEXT_MODEL, reasoningOptions, logGroqError, AIQuotaError, AIServiceError } from "../services/ai";

// IA no atendimento: the clinical AI tasks (one function per task). Rules shared by every prompt:
// only what the text says, empty when missing, no diagnosis or ICD codes, third person, pt-BR.
// Patient identifiers are removed before anything leaves the server (pseudonymize).

const BASE_RULES = `Regras obrigatórias:
- Use SOMENTE informações presentes no texto recebido. Nunca invente fatos, falas, sintomas, datas ou números.
- Se não houver informação para um campo, deixe-o como string vazia e cite o que faltou em "missing".
- Não faça diagnóstico, não sugira CID, não use rótulos diagnósticos que não estejam escritos no texto.
- Linguagem técnica, objetiva e respeitosa, em português do Brasil, na terceira pessoa ("o(a) paciente").
- Responda apenas com um objeto JSON válido, sem texto antes ou depois.`;

/** Replaces the patient's name (full and each part) and CPF with neutral words. */
export function pseudonymize(text: string, patient: { fullName?: string | null; cpf?: string | null }) {
  let out = text;
  const parts = (patient.fullName ?? "")
    .split(/\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3);
  const names = [patient.fullName?.trim() ?? "", ...parts].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const n of names) {
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "giu"), "o(a) paciente");
  }
  out = out.replace(/o\(a\) paciente(\s+o\(a\) paciente)+/gi, "o(a) paciente");
  const cpf = (patient.cpf ?? "").replace(/\D/g, "");
  if (cpf.length === 11) {
    const pattern = cpf.split("").join("[.\\-\\s]?");
    out = out.replace(new RegExp(pattern, "g"), "[CPF]");
  }
  return out;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new AIServiceError("A IA não devolveu um rascunho válido. Tente de novo.");
    return JSON.parse(m[0]);
  }
}

async function completeJson<S extends z.ZodTypeAny>(context: string, system: string, user: string, schema: S, maxTokens = 3000): Promise<z.output<S>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const completion = await groq.chat.completions.create({
        model: GROQ_TEXT_MODEL,
        ...reasoningOptions(GROQ_TEXT_MODEL),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.2,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
      });
      const text = completion.choices[0]?.message?.content;
      if (!text) throw new AIServiceError("A IA retornou uma resposta vazia.");
      const parsed = schema.safeParse(parseJson(text));
      if (!parsed.success) throw new AIServiceError("A IA não devolveu um rascunho válido. Tente de novo.");
      return parsed.data as z.output<S>;
    } catch (error) {
      if (error instanceof AIServiceError) throw error;
      const status = (error as { status?: number }).status;
      if (status === 429) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        throw new AIQuotaError("A IA está com muitos pedidos agora. Aguarde alguns instantes e tente de novo.");
      }
      logGroqError(context, GROQ_TEXT_MODEL, error);
      throw new AIServiceError("Não foi possível falar com a IA. Tente de novo.");
    }
  }
  throw new AIQuotaError("A IA está com muitos pedidos agora. Aguarde alguns instantes e tente de novo.");
}

const str = z.preprocess((v) => (v === null || v === undefined ? "" : typeof v === "string" ? v : String(v)), z.string());
const strList = z.preprocess((v) => (Array.isArray(v) ? v.map(String) : []), z.array(z.string()));

export const evolutionDraftSchema = z.object({
  evolutionNotes: str,
  clinicalObservations: str,
  nextSteps: str,
  missing: strList,
});
export type EvolutionDraft = z.output<typeof evolutionDraftSchema>;

const DRAFT_SYSTEM = `Você ajuda psicólogas a redigir a evolução de uma sessão no prontuário, a partir das anotações rápidas que ELA escreveu depois da sessão. Você redige; ela revisa e decide.

${BASE_RULES}

Formato do JSON:
{
  "evolutionNotes": "texto corrido da evolução: o que foi trabalhado, o que o(a) paciente relatou e como se apresentou",
  "clinicalObservations": "observações clínicas que a psicóloga anotou (comportamento, afeto, adesão), só se existirem",
  "nextSteps": "combinados, tarefas e foco para a próxima sessão, só se existirem",
  "missing": ["pontos clínicos que ficaram vagos e a psicóloga pode querer completar, em frases curtas"]
}

Em "missing", cite só conteúdo clínico (ex.: "como o(a) paciente reagiu à técnica"). Nunca cite data, horário, duração, nome ou dados cadastrais: esses campos ficam no formulário. Se nada faltar, devolva [].`;

/** Draft of a session evolution from the psychologist's quick notes (nothing is saved). */
export async function draftEvolution(input: {
  notes: string;
  previous?: { date: string; evolutionNotes: string; nextSteps?: string | null } | null;
  patient: { fullName?: string | null; cpf?: string | null };
}): Promise<EvolutionDraft> {
  const notes = pseudonymize(input.notes.slice(0, 6000), input.patient);
  let user = `Anotações da psicóloga sobre a sessão de hoje:\n"""\n${notes}\n"""`;
  if (input.previous) {
    const prev = pseudonymize(
      `${input.previous.evolutionNotes.slice(0, 2500)}${input.previous.nextSteps ? `\nPróximos passos combinados: ${input.previous.nextSteps.slice(0, 800)}` : ""}`,
      input.patient,
    );
    user += `\n\nEvolução da sessão anterior (${input.previous.date}), só como contexto de continuidade — não copie, use apenas para relacionar com o que foi anotado hoje:\n"""\n${prev}\n"""`;
  }
  return completeJson("clinical draftEvolution", DRAFT_SYSTEM, user, evolutionDraftSchema);
}

// ========== Fase 4: resumo da sessão transcrita e evolução a partir dele ==========

const quoteList = z.preprocess(
  (v) =>
    Array.isArray(v)
      ? v
          .filter((q) => q && typeof q === "object")
          .map((q: any) => ({ texto: String(q.texto ?? ""), minuto: String(q.minuto ?? ""), falante: String(q.falante ?? "") }))
          .filter((q) => q.texto.trim())
      : [],
  z.array(z.object({ texto: z.string(), minuto: z.string(), falante: z.string() })),
);

export const sessionSummarySchema = z.object({
  temas: strList,
  relatos: strList,
  emocoes: strList,
  eventos: strList,
  combinados: strList,
  frasesMarcantes: quoteList,
  pontosDeAtencao: strList,
});
export type SessionSummary = z.output<typeof sessionSummarySchema>;

export const emptySummary = (): SessionSummary => ({
  temas: [],
  relatos: [],
  emocoes: [],
  eventos: [],
  combinados: [],
  frasesMarcantes: [],
  pontosDeAtencao: [],
});

const SUMMARY_FORMAT = `Formato do JSON (listas de frases curtas; lista vazia quando não houver):
{
  "temas": ["assuntos trabalhados na sessão"],
  "relatos": ["fatos e situações que o(a) paciente contou"],
  "emocoes": ["emoções e estados que o(a) paciente nomeou ou descreveu, com as palavras dele(a) quando possível"],
  "eventos": ["acontecimentos da vida do(a) paciente citados (trabalho, família, saúde...)"],
  "combinados": ["tarefas, combinados e próximos passos acertados na sessão"],
  "frasesMarcantes": [{"texto": "fala literal, copiada do texto", "minuto": "mm:ss", "falante": "paciente | psicóloga"}],
  "pontosDeAtencao": ["pontos que a psicóloga pode querer retomar (ex.: menção a risco, mudança importante), sem interpretar nem diagnosticar"]
}`;

const BLOCK_SYSTEM = `Você ajuda psicólogas a organizar a transcrição automática de uma sessão. Você recebe UM TRECHO da transcrição, com marcação de tempo e de quem fala ("Paciente" ou "Psicóloga"). A transcrição automática pode ter erros: na dúvida, não use a frase.

${BASE_RULES}
- Frases marcantes: no máximo 3 por trecho, copiadas literalmente do texto.

${SUMMARY_FORMAT}`;

const MERGE_SYSTEM = `Você recebe os resumos parciais, em ordem, de trechos de UMA mesma sessão de psicoterapia. Junte-os num único resumo da sessão: elimine repetições, mantenha a ordem em que os assuntos apareceram e não acrescente nada que não esteja nos resumos parciais.

${BASE_RULES}
- Frases marcantes: no máximo 6 no total, as mais relevantes, mantendo texto, minuto e falante como vieram.

${SUMMARY_FORMAT}`;

/** Summary of one block of transcript lines ("[mm:ss] Paciente: ..."). */
export function summarizeTranscriptBlock(block: string, index: number, total: number, patient: { fullName?: string | null; cpf?: string | null }) {
  const user = `Trecho ${index + 1} de ${total} da transcrição:\n"""\n${pseudonymize(block, patient)}\n"""`;
  return completeJson("clinical summarizeTranscriptBlock", BLOCK_SYSTEM, user, sessionSummarySchema, 2500);
}

/** One summary from the partial ones (already pseudonymized). */
export function mergeTranscriptSummary(parts: SessionSummary[]) {
  const user = `Resumos parciais, em ordem:\n${JSON.stringify(parts)}`;
  return completeJson("clinical mergeTranscriptSummary", MERGE_SYSTEM, user, sessionSummarySchema, 3000);
}

/** Splits transcript lines into blocks of about maxChars (~2.500 tokens in Portuguese). */
export function transcriptBlocks(lines: string[], maxChars = 9000): string[] {
  const blocks: string[] = [];
  let cur = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > maxChars) {
      blocks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n" : "") + line.slice(0, maxChars);
  }
  if (cur) blocks.push(cur);
  return blocks;
}

const SESSION_DRAFT_SYSTEM = `Você ajuda psicólogas a redigir a evolução de uma sessão no prontuário a partir do RESUMO da transcrição da sessão (e das anotações dela, quando houver). As anotações da psicóloga têm prioridade sobre o resumo. Você redige; ela revisa e decide.

${BASE_RULES}

Formato do JSON:
{
  "evolutionNotes": "texto corrido da evolução: o que foi trabalhado, o que o(a) paciente relatou e como se apresentou",
  "clinicalObservations": "observações clínicas (afeto, comportamento, adesão) só se estiverem nas anotações ou no resumo",
  "nextSteps": "combinados e foco para a próxima sessão, só se existirem",
  "missing": ["pontos clínicos que ficaram vagos e a psicóloga pode querer completar, em frases curtas"]
}

Não cite falas literais longas na evolução. Em "missing", cite só conteúdo clínico, nunca data, horário, duração ou nome.`;

/** Evolution draft from a session summary (+ the psychologist's meeting notes). Nothing is saved. */
export async function draftEvolutionFromSession(input: {
  summary: SessionSummary;
  notes?: string | null;
  previous?: { date: string; evolutionNotes: string; nextSteps?: string | null } | null;
  patient: { fullName?: string | null; cpf?: string | null };
}): Promise<EvolutionDraft> {
  let user = `Resumo da transcrição da sessão de hoje:\n${JSON.stringify(input.summary)}`;
  if (input.notes?.trim()) user += `\n\nAnotações da psicóloga:\n"""\n${pseudonymize(input.notes.slice(0, 4000), input.patient)}\n"""`;
  if (input.previous) {
    const prev = pseudonymize(
      `${input.previous.evolutionNotes.slice(0, 2500)}${input.previous.nextSteps ? `\nPróximos passos combinados: ${input.previous.nextSteps.slice(0, 800)}` : ""}`,
      input.patient,
    );
    user += `\n\nEvolução da sessão anterior (${input.previous.date}), só como contexto de continuidade:\n"""\n${prev}\n"""`;
  }
  return completeJson("clinical draftEvolutionFromSession", SESSION_DRAFT_SYSTEM, user, evolutionDraftSchema);
}

// ========== Fase 5: acompanhamento entre sessões ==========

const refs = z.preprocess((v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []), z.array(z.string()));
const objList = <T extends z.ZodRawShape>(shape: T) =>
  z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []), z.array(z.object(shape)));

export const followupSchema = z.object({
  temasRecorrentes: objList({ tema: str, sessoes: refs }),
  mudancas: objList({ aspecto: str, antes: str, agora: str, sessoes: refs }),
  combinadosPendentes: objList({ texto: str, sessoes: refs }),
  pontosParaExplorar: objList({ texto: str, sessoes: refs }),
});
export type Followup = z.output<typeof followupSchema>;

const FOLLOWUP_SYSTEM = `Você ajuda psicólogas a acompanhar a evolução de um(a) paciente ENTRE as sessões. Você recebe os registros das últimas sessões, em ordem cronológica, cada um com um código (S1, S2, ...). Seu papel é organizar o que está escrito para apoiar a reflexão da psicóloga, nunca concluir por ela.

${BASE_RULES}
- Cada item deve citar, em "sessoes", os códigos das sessões de onde saiu (ex.: ["S2","S5"]). Use só códigos que existem.
- "mudancas": só quando os registros mostram claramente uma diferença entre sessões; "antes" e "agora" com as palavras dos registros.
- "combinadosPendentes": combinados ou tarefas registrados que não aparecem como retomados ou concluídos em sessões posteriores.
- "pontosParaExplorar": assuntos citados que não foram aprofundados ou que a psicóloga marcou para retomar; escreva como tema, não como interpretação.
- No máximo 6 itens por lista.

Formato do JSON:
{
  "temasRecorrentes": [{"tema": "...", "sessoes": ["S1","S3"]}],
  "mudancas": [{"aspecto": "...", "antes": "...", "agora": "...", "sessoes": ["S1","S4"]}],
  "combinadosPendentes": [{"texto": "...", "sessoes": ["S4"]}],
  "pontosParaExplorar": [{"texto": "...", "sessoes": ["S2"]}]
}`;

/** Follow-up reading of the records (already labeled S1..Sn, oldest first, pseudonymized here). */
export function buildFollowup(records: string[], patient: { fullName?: string | null; cpf?: string | null }) {
  const user = records.map((r) => pseudonymize(r, patient)).join("\n\n");
  return completeJson("clinical buildFollowup", FOLLOWUP_SYSTEM, `Registros das sessões:\n\n${user}`, followupSchema, 3000);
}

// ========== Documentos escritos pela IA (fase 2 dos Documentos) ==========

const sectionList = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []),
  z.array(z.object({ titulo: str, paragrafos: strList })),
);
export const aiDocumentDraftSchema = z.object({ secoes: sectionList, passos: strList, missing: strList });
export type AiDocumentDraft = z.output<typeof aiDocumentDraftSchema>;

const DOC_RULES = `${BASE_RULES}
- Os registros vêm marcados S1, S2... (do mais antigo ao mais recente), com a data de cada sessão. Não cite os códigos S1, S2 no texto.
- Inclua somente o necessário para a finalidade informada. Detalhes íntimos que não respondem à finalidade ficam de fora (sigilo profissional).
- Parágrafos curtos, sem listas com marcadores, sem títulos dentro dos parágrafos.
- Em "missing", liste em frases curtas o que a psicóloga precisaria completar e não estava nos registros.`;

const REPORT_SYSTEM = `Você ajuda psicólogas a redigir um RELATÓRIO PSICOLÓGICO, no modelo da Resolução CFP nº 06/2019, a partir dos registros do prontuário que ELA escreveu. Você redige; ela revisa, completa e assina.

${DOC_RULES}
- "Procedimento": diga quantas sessões constam nos registros, o período (primeira e última data) e que se trata de acompanhamento psicológico; não invente técnicas ou testes que não estejam escritos.
- "Conclusão": responda à finalidade só até onde os registros sustentam. Se não sustentam, diga isso de forma objetiva e registre em "missing".

Formato do JSON:
{
  "secoes": [
    {"titulo": "Descrição da demanda", "paragrafos": ["..."]},
    {"titulo": "Procedimento", "paragrafos": ["..."]},
    {"titulo": "Análise", "paragrafos": ["..."]},
    {"titulo": "Conclusão", "paragrafos": ["..."]}
  ],
  "passos": [],
  "missing": ["..."]
}`;

const REFERRAL_SYSTEM = `Você ajuda psicólogas a redigir uma carta de ENCAMINHAMENTO para outro profissional, a partir dos registros do prontuário que ELA escreveu e do motivo que ela informou. Você redige; ela revisa e assina.

${DOC_RULES}
- Seja breve: no máximo 2 parágrafos por seção. Foque no motivo do encaminhamento e no que pode ajudar o outro profissional.

Formato do JSON:
{
  "secoes": [
    {"titulo": "Motivo do encaminhamento", "paragrafos": ["..."]},
    {"titulo": "Breve histórico do acompanhamento", "paragrafos": ["..."]},
    {"titulo": "O que se espera da avaliação", "paragrafos": ["..."]}
  ],
  "passos": [],
  "missing": ["..."]
}`;

const MATERIAL_SYSTEM = `Você ajuda psicólogas a preparar um MATERIAL DE APOIO para o paciente levar para casa (psicoeducação ou exercício), sobre o tema que ELA informou. Ela revisa antes de entregar.

Regras obrigatórias:
- Escreva para o paciente, na segunda pessoa ("você"), em português do Brasil simples, acolhedor e sem jargão.
- Conteúdo geral e amplamente aceito na psicologia. Não faça diagnóstico, não cite CID, não fale de remédios, não prometa resultados.
- Não mencione fatos da vida de nenhum paciente: o material é genérico sobre o tema.
- Se o tema envolver sofrimento intenso, crise ou pensamentos de morte, inclua um parágrafo final lembrando que, em momentos de crise, é possível ligar 188 (CVV, gratuito, 24 horas) ou 192 (SAMU), além de falar com a psicóloga.
- Parágrafos curtos. A primeira seção tem como "titulo" o título do material.
- "passos": só quando o formato pedir exercício; cada passo é uma frase curta e prática, de 4 a 8 passos. Caso contrário, [].
- Em "missing", devolva [].
- Responda apenas com um objeto JSON válido, sem texto antes ou depois.

Formato do JSON:
{
  "secoes": [
    {"titulo": "título do material", "paragrafos": ["introdução ao tema..."]},
    {"titulo": "subtítulo", "paragrafos": ["..."]}
  ],
  "passos": ["..."],
  "missing": []
}`;

type PatientIds = { fullName?: string | null; cpf?: string | null };
const recordsBlock = (records: string[], patient: PatientIds) => `Registros das sessões:\n\n${records.map((r) => pseudonymize(r, patient)).join("\n\n")}`;

/** Draft of a psychological report from the records (labeled S1..Sn) and the stated purpose. */
export function draftReport(input: { recipient: string; question: string; records: string[]; patient: PatientIds }) {
  const user = `Solicitante: ${pseudonymize(input.recipient.slice(0, 200), input.patient)}
Finalidade (o que o relatório precisa responder): ${pseudonymize(input.question.slice(0, 1200), input.patient)}

${recordsBlock(input.records, input.patient)}`;
  return completeJson("clinical draftReport", REPORT_SYSTEM, user, aiDocumentDraftSchema, 2500);
}

/** Draft of a referral letter to another professional. */
export function draftReferral(input: { professional: string; reason: string; records: string[]; patient: PatientIds }) {
  const user = `Profissional de destino: ${input.professional.slice(0, 120)}
Motivo informado pela psicóloga: ${pseudonymize(input.reason.slice(0, 1200), input.patient)}

${recordsBlock(input.records, input.patient)}`;
  return completeJson("clinical draftReferral", REFERRAL_SYSTEM, user, aiDocumentDraftSchema, 1800);
}

/** Support material for the patient on a topic (no record is read). */
export function draftSupportMaterial(input: { topic: string; format: "explicacao" | "exercicio" | "ambos"; patient: PatientIds }) {
  const formats = { explicacao: "explicação do tema", exercicio: "exercício prático", ambos: "explicação do tema seguida de um exercício prático" };
  const user = `Tema: ${pseudonymize(input.topic.slice(0, 300), input.patient)}
Formato: ${formats[input.format]}`;
  return completeJson("clinical draftSupportMaterial", MATERIAL_SYSTEM, user, aiDocumentDraftSchema, 1800);
}
