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
