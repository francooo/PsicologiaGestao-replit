// Documentos com modelos: the content of templates and generated documents is the editor's JSON
// (TipTap/ProseMirror), never HTML. The server only accepts the node and mark types below and
// rebuilds every node from scratch (cleanDocContent), so nothing outside this list is ever stored.
// "field" nodes are the automatic fields of a template ({paciente.nome}…); a generated document has
// them replaced by the patient's data (fillFields) before it is saved.

export const DOCUMENT_FIELDS = [
  { key: "paciente.nome", label: "Nome do paciente", group: "Paciente" },
  { key: "paciente.cpf", label: "CPF do paciente", group: "Paciente" },
  { key: "paciente.nascimento", label: "Data de nascimento", group: "Paciente" },
  { key: "paciente.idade", label: "Idade", group: "Paciente" },
  { key: "paciente.endereco", label: "Endereço", group: "Paciente" },
  { key: "responsavel.nome", label: "Nome do responsável", group: "Responsável" },
  { key: "responsavel.cpf", label: "CPF do responsável", group: "Responsável" },
  { key: "psicologa.nome", label: "Nome da profissional", group: "Profissional" },
  { key: "psicologa.titulo", label: "Título (Psicóloga/Psicanalista)", group: "Profissional" },
  { key: "psicologa.crp", label: "CRP", group: "Profissional" },
  { key: "clinica.nome", label: "Nome da clínica", group: "Clínica" },
  { key: "clinica.cnpj", label: "CNPJ da clínica", group: "Clínica" },
  { key: "sessao.data", label: "Data da sessão", group: "Sessão" },
  { key: "sessao.horario", label: "Horário da sessão", group: "Sessão" },
  { key: "hoje", label: "Data de hoje (por extenso)", group: "Data" },
] as const;

export type DocumentFieldKey = (typeof DOCUMENT_FIELDS)[number]["key"];
export type DocumentFieldValues = Partial<Record<DocumentFieldKey, string>>;

const FIELD_KEYS = new Set<string>(DOCUMENT_FIELDS.map((f) => f.key));
export const isDocumentField = (k: unknown): k is DocumentFieldKey => typeof k === "string" && FIELD_KEYS.has(k);
export const fieldLabel = (k: string) => DOCUMENT_FIELDS.find((f) => f.key === k)?.label ?? k;

/** Shown where a field has no data in the patient's record, so the professional sees what to fill. */
export const EMPTY_FIELD = "__________";

export type DocNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string }[];
};

const MAX_TEXT = 200_000;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const ALIGN = new Set(["left", "center", "right", "justify"]);
const MARKS = new Set(["bold", "italic", "underline"]);
const BLOCK_CHILDREN: Record<string, Set<string>> = {
  doc: new Set(["paragraph", "heading", "bulletList", "orderedList", "horizontalRule"]),
  bulletList: new Set(["listItem"]),
  orderedList: new Set(["listItem"]),
  listItem: new Set(["paragraph", "heading", "bulletList", "orderedList"]),
};
const INLINE_PARENTS = new Set(["paragraph", "heading"]);

export class DocContentError extends Error {}

/**
 * Rebuilds the editor JSON keeping only the allowed nodes, marks and attributes.
 * Throws DocContentError when something outside the list (or over the limits) is present.
 */
export function cleanDocContent(input: unknown, opts: { allowFields: boolean }): DocNode {
  let nodes = 0;
  let chars = 0;

  const marksOf = (m: unknown) => {
    if (m === undefined) return undefined;
    if (!Array.isArray(m)) throw new DocContentError("Formatação inválida.");
    const out = m.map((x) => {
      const t = (x as any)?.type;
      if (!MARKS.has(t)) throw new DocContentError(`Formatação não permitida: ${String(t)}.`);
      return { type: t as string };
    });
    return out.length ? out : undefined;
  };
  const align = (a: any) => (ALIGN.has(a?.textAlign) && a.textAlign !== "left" ? { textAlign: a.textAlign as string } : {});

  const walk = (n: unknown, parent: string, depth: number): DocNode => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new DocContentError("Documento grande demais.");
    if (!n || typeof n !== "object") throw new DocContentError("Conteúdo inválido.");
    const node = n as DocNode;
    const inline = INLINE_PARENTS.has(parent);

    if (inline) {
      if (node.type === "text") {
        if (typeof node.text !== "string" || node.text.length === 0) throw new DocContentError("Texto inválido.");
        chars += node.text.length;
        if (chars > MAX_TEXT) throw new DocContentError("Documento grande demais.");
        const marks = marksOf(node.marks);
        return marks ? { type: "text", text: node.text, marks } : { type: "text", text: node.text };
      }
      if (node.type === "hardBreak") return { type: "hardBreak" };
      if (node.type === "field") {
        if (!opts.allowFields) throw new DocContentError("Campo automático fora de um modelo.");
        const key = node.attrs?.key;
        if (!isDocumentField(key)) throw new DocContentError("Campo automático desconhecido.");
        const marks = marksOf(node.marks);
        return marks ? { type: "field", attrs: { key }, marks } : { type: "field", attrs: { key } };
      }
      throw new DocContentError(`Elemento não permitido: ${String(node.type)}.`);
    }

    const allowed = BLOCK_CHILDREN[parent];
    if (!allowed?.has(node.type)) throw new DocContentError(`Elemento não permitido: ${String(node.type)}.`);
    const kids = node.content === undefined ? [] : node.content;
    if (!Array.isArray(kids)) throw new DocContentError("Conteúdo inválido.");

    switch (node.type) {
      case "horizontalRule":
        return { type: "horizontalRule" };
      case "paragraph": {
        const out: DocNode = { type: "paragraph", attrs: align(node.attrs) };
        if (kids.length) out.content = kids.map((k) => walk(k, "paragraph", depth + 1));
        return out;
      }
      case "heading": {
        const lvl = Number((node.attrs as any)?.level);
        const level = lvl === 1 || lvl === 2 || lvl === 3 ? lvl : 2;
        const out: DocNode = { type: "heading", attrs: { level, ...align(node.attrs) } };
        if (kids.length) out.content = kids.map((k) => walk(k, "heading", depth + 1));
        return out;
      }
      case "orderedList": {
        const start = Number((node.attrs as any)?.start);
        return {
          type: "orderedList",
          attrs: { start: Number.isInteger(start) && start > 0 && start < 10_000 ? start : 1 },
          content: kids.map((k) => walk(k, "orderedList", depth + 1)),
        };
      }
      default: // bulletList, listItem
        return { type: node.type, content: kids.map((k) => walk(k, node.type, depth + 1)) };
    }
  };

  const root = input as DocNode;
  if (!root || typeof root !== "object" || root.type !== "doc" || !Array.isArray(root.content)) {
    throw new DocContentError("Conteúdo inválido.");
  }
  return { type: "doc", content: root.content.map((k) => walk(k, "doc", 1)) };
}

/** Replaces every field node with the patient's data (or EMPTY_FIELD), keeping its formatting. */
export function fillFields(doc: DocNode, values: DocumentFieldValues): DocNode {
  const fill = (n: DocNode): DocNode => {
    if (n.type === "field") {
      const v = values[n.attrs?.key as DocumentFieldKey];
      const text = v && v.trim() ? v : EMPTY_FIELD;
      return n.marks ? { type: "text", text, marks: n.marks } : { type: "text", text };
    }
    return n.content ? { ...n, content: n.content.map(fill) } : n;
  };
  return fill(doc);
}

/** Whether the template uses any of these fields (e.g. the session ones ask which session first). */
export function usesFields(doc: DocNode, keys: string[]): boolean {
  const want = new Set(keys);
  const has = (n: DocNode): boolean => (n.type === "field" && want.has(String(n.attrs?.key))) || !!n.content?.some(has);
  return has(doc);
}
