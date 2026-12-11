import { PROFESSIONAL_TITLES, professionalTitleLabel } from "@shared/professional-title";
import { callRoute, routeError } from "../dispatch";
import { rows } from "../card";
import type { AgentContext } from "../context";
import { OperationError, type ReadOperation, type WriteOperation } from "./types";
import { matches, plain } from "./helpers";

// Fase 5: the user's own profile (never someone else's: the routes only reach the logged-in
// user). Name, phone, title, short bio and specializations; CPF, CRP, birth date and photo stay
// on the screen. Creating a new specialization area stays on the screen too: areas are shared by
// every clinic of the system.

const PROFILE_ROLES = ["admin", "psychologist"];
const PROFILE_KEYS = ["/api/profile", "/api/user", "/api/psychologists"];

type Profile = {
  fullName: string;
  email: string;
  psychologist: { phone: string | null; bio: string | null; professionalTitle: string; crpNumber: string | null } | null;
  specializations: { id: number; name: string; category: string | null }[];
};

async function myProfile(ctx: AgentContext) {
  const res = await callRoute(ctx.auth, { method: "GET", path: "/api/profile" });
  if (!res.ok) throw new OperationError(routeError(res));
  return res.body as Profile;
}

async function allAreas(ctx: AgentContext) {
  const res = await callRoute(ctx.auth, { method: "GET", path: "/api/specialization-areas" });
  if (!res.ok) throw new OperationError(routeError(res));
  const grouped = res.body as Record<string, { id: number; name: string }[]>;
  return Object.entries(grouped).flatMap(([category, list]) => list.map((a) => ({ ...a, category })));
}

/** "TCC, ansiedade" → the areas, one by name (asks which when several match). */
function pickAreas(areas: { id: number; name: string }[], typed: unknown) {
  const names = String(typed ?? "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  return names.map((n) => {
    const exact = areas.filter((a) => plain(a.name) === plain(n));
    const found = exact.length ? exact : areas.filter((a) => matches(a.name, n));
    if (found.length === 1) return found[0];
    if (found.length > 1) throw new OperationError(`Mais de uma área para "${n}": pergunte qual.`, { opcoes: found.slice(0, 10).map((a) => a.name) });
    throw new OperationError(`Não existe a área "${n}". Use areas_especializacao; uma área nova é criada na tela de Perfil.`);
  });
}

export const profileReads: ReadOperation[] = [
  {
    key: "meu_perfil",
    kind: "read",
    area: "perfil",
    roles: PROFILE_ROLES,
    hint: "seu perfil: nome, telefone, título, apresentação e especializações",
    params: {},
    run: async (ctx) => {
      const p = await myProfile(ctx);
      return {
        nome: p.fullName,
        email: p.email,
        telefone: p.psychologist?.phone ?? undefined,
        titulo: p.psychologist ? professionalTitleLabel(p.psychologist.professionalTitle) : undefined,
        crp: p.psychologist?.crpNumber ?? undefined,
        apresentacao: p.psychologist?.bio ?? undefined,
        especializacoes: p.specializations.map((s) => s.name),
        temPerfilDePsicologa: !!p.psychologist,
      };
    },
  },
  {
    key: "areas_especializacao",
    kind: "read",
    area: "perfil",
    roles: PROFILE_ROLES,
    hint: "áreas de especialização que existem, por categoria [busca]",
    params: { busca: { type: "string", description: "Parte do nome" } },
    run: async (ctx, a) => {
      const areas = (await allAreas(ctx)).filter((x) => matches(x.name, a.busca) || matches(x.category, a.busca));
      const byCategory: Record<string, string[]> = {};
      for (const x of areas.slice(0, 150)) (byCategory[x.category] ??= []).push(x.name);
      return { total: areas.length, areas: byCategory, listaCortada: areas.length > 150 };
    },
  },
];

export const profileWrites: WriteOperation[] = [
  {
    key: "editar_meu_perfil",
    kind: "write",
    area: "perfil",
    roles: PROFILE_ROLES,
    hint: "muda o seu perfil: [nome, telefone, titulo: psicologa|psicanalista, apresentacao]",
    params: {
      nome: { type: "string", description: "Seu nome completo" },
      telefone: { type: "string", description: "Seu telefone com DDD" },
      titulo: { type: "string", description: "Seu título profissional", enum: [...PROFESSIONAL_TITLES] },
      apresentacao: { type: "string", description: "Texto curto de apresentação (bio)" },
    },
    prepare: async (ctx, a) => {
      const p = await myProfile(ctx);
      const body: Record<string, string> = {};
      if (a.nome !== undefined) {
        const n = String(a.nome).trim();
        if (n.length < 3) throw new OperationError("Informe o nome completo.");
        body.fullName = n.slice(0, 150);
      }
      if (a.telefone !== undefined) {
        const d = String(a.telefone).replace(/\D/g, "");
        if (d.length < 10 || d.length > 13) throw new OperationError("O telefone precisa ter DDD e número.");
        body.phone = String(a.telefone).trim();
      }
      if (a.titulo !== undefined) body.professionalTitle = a.titulo;
      if (a.apresentacao !== undefined) body.bio = String(a.apresentacao).trim().slice(0, 1000);
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar: nome, telefone, titulo ou apresentacao.");
      const psychOnly = ["phone", "professionalTitle", "bio"].filter((k) => k in body);
      if (psychOnly.length && !p.psychologist) {
        throw new OperationError("Telefone, título e apresentação ficam no perfil de psicóloga, que você não tem nesta clínica.");
      }
      return {
        request: { method: "PATCH", path: "/api/profile", body },
        card: {
          title: "Editar meu perfil",
          tone: "default",
          icon: "user",
          rows: rows(
            ["Nome", body.fullName && `${p.fullName} → ${body.fullName}`],
            ["Telefone", body.phone],
            ["Título", body.professionalTitle && professionalTitleLabel(body.professionalTitle)],
            ["Apresentação", body.bio],
            ["Atenção", body.fullName ? "o nome muda em todas as clínicas em que você trabalha" : undefined],
          ),
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: "Perfil atualizado.",
        invalidates: PROFILE_KEYS,
      };
    },
  },
  {
    key: "minhas_especializacoes",
    kind: "write",
    area: "perfil",
    roles: PROFILE_ROLES,
    hint: "adiciona ou tira áreas das suas especializações: [adicionar, remover] (nomes separados por vírgula)",
    params: {
      adicionar: { type: "string", description: "Áreas a incluir, separadas por vírgula" },
      remover: { type: "string", description: "Áreas a tirar, separadas por vírgula" },
    },
    prepare: async (ctx, a) => {
      if (!a.adicionar && !a.remover) throw new OperationError("Diga o que adicionar ou remover.");
      const [p, areas] = await Promise.all([myProfile(ctx), allAreas(ctx)]);
      if (!p.psychologist) throw new OperationError("Especializações ficam no perfil de psicóloga, que você não tem nesta clínica.");
      const current = new Map(p.specializations.map((s) => [s.id, s.name]));
      const add = a.adicionar ? pickAreas(areas, a.adicionar) : [];
      const remove = a.remover ? pickAreas(p.specializations, a.remover) : [];
      const next = new Map(current);
      for (const x of add) next.set(x.id, x.name);
      for (const x of remove) next.delete(x.id);
      const added = add.filter((x) => !current.has(x.id)).map((x) => x.name);
      const removed = remove.map((x) => x.name);
      if (!added.length && !removed.length) throw new OperationError("Nada muda: essas áreas já estão assim no seu perfil.");
      return {
        request: { method: "PUT", path: "/api/profile/specializations", body: { specializationIds: Array.from(next.keys()) } },
        card: {
          title: "Minhas especializações",
          tone: "default",
          icon: "user",
          rows: rows(
            ["Incluir", added.join(", ")],
            ["Tirar", removed.join(", ")],
            ["Ficam", Array.from(next.values()).join(", ") || "nenhuma"],
          ),
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: "Especializações atualizadas.",
        invalidates: PROFILE_KEYS,
      };
    },
  },
];
