import { storage } from "../../storage";
import { callRoute, routeError } from "../dispatch";
import { cardDate, rows } from "../card";
import type { AgentContext } from "../context";
import { OperationError, type Param, type ReadOperation, type WriteOperation } from "./types";
import { isoDate, isoDay, LIST_LIMIT, psychologistNames, range, resolvePsychologist } from "./helpers";

// Fase 4: lançamentos (cash flow), Receita Saúde receipts and the psychologists' payouts
// (repasses). Only the clinic's admin and psychologists; a psychologist only her own entries
// and sessions (the routes filter the same way). No CPF reaches the model: receipts come back
// as session, amount and what is missing. No deletions (lançamentos, receipts).

const FINANCE_ROLES = ["admin", "psychologist"];
const TX_KEYS = ["/api/transactions"];
const RECEIPT_KEYS = ["/api/health-receipts"];
const PAYOUT_KEYS = ["/api/admin/commissions"];

const TYPE_EN: Record<string, string> = { receita: "income", despesa: "expense" };
const TYPE_PT: Record<string, string> = { income: "receita", expense: "despesa" };
const PAYOUT_STATUS: Record<string, string> = { pending: "pendente", paid: "pago", cancelled: "cancelado" };
const RECEIPT_ISSUES: Record<string, string> = {
  patient_not_found: "paciente não cadastrado",
  ambiguous: "mais de um paciente com esse nome",
  no_patient_cpf: "falta o CPF do paciente",
  no_payer_cpf: "falta o CPF do responsável que pagou",
  no_psychologist_cpf: "falta o CPF da psicóloga",
  no_crp: "falta o CRP da psicóloga",
};

const brl = (v: unknown) => `R$ ${Number(v).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const dmy = (iso: string) => isoDate(iso).split("-").reverse().join("/");

function amountOf(v: unknown, field = "valor") {
  // "1.250,50" (Brazilian) or "1250.50" / 150
  const raw = String(v).replace(/[R$\s]/g, "");
  const thousands = raw.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(raw);
  const n = Number(thousands ? raw.replace(/\./g, "").replace(",", ".") : raw);
  if (!Number.isFinite(n) || n <= 0 || n > 1000000) throw new OperationError(`${field} inválido.`);
  return Math.round(n * 100) / 100;
}

function monthOf(v: unknown) {
  const s = String(v ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new OperationError("mes deve estar no formato AAAA-MM.");
  return s;
}

/** An entry this user may change (the route's rule: admin any, others only theirs). */
async function ownTransaction(ctx: AgentContext, id: unknown) {
  const tx = await storage.getTransaction(ctx.companyId, Number(id));
  if (!tx || (ctx.role !== "admin" && tx.responsibleId !== ctx.userId)) {
    throw new OperationError("Lançamento não encontrado (ou não é seu). Use lancamentos para achar o lancamento_id.");
  }
  return tx;
}

async function payout(ctx: AgentContext, id: unknown) {
  const c = await storage.getCommission(ctx.companyId, Number(id));
  if (!c) throw new OperationError("Repasse não encontrado. Use repasses para achar o repasse_id.");
  return c;
}

const TX_PARAMS: Record<string, Param> = {
  tipo: { type: "string", description: "receita ou despesa", enum: ["receita", "despesa"] },
  descricao: { type: "string", description: "Descrição" },
  valor: { type: "string", description: "Valor em reais, ex.: 150 ou 150,00" },
  categoria: {
    type: "string",
    description: "Receitas: Consulta, Avaliação, Sessão em Grupo, Workshop, Outro. Despesas: Aluguel, Água, Luz, Internet, Material de Escritório, Limpeza, Outro (ou outra)",
  },
  data: { type: "string", description: "Dia, AAAA-MM-DD" },
  consulta_id: { type: "integer", description: "Consulta ligada (opcional)" },
};

/** The transaction columns these args set. */
async function txBody(ctx: AgentContext, a: Record<string, any>) {
  const b: Record<string, any> = {};
  if (a.tipo !== undefined) b.type = TYPE_EN[a.tipo];
  if (a.descricao !== undefined) {
    const d = String(a.descricao).trim().slice(0, 200);
    if (!d) throw new OperationError("A descrição não pode ficar vazia.");
    b.description = d;
  }
  if (a.valor !== undefined) b.amount = amountOf(a.valor);
  if (a.categoria !== undefined) b.category = String(a.categoria).trim().slice(0, 60);
  if (a.data !== undefined) b.date = isoDay(a.data);
  if (a.consulta_id !== undefined) {
    if (!(await storage.getAppointment(ctx.companyId, Number(a.consulta_id)))) throw new OperationError("Consulta não encontrada.");
    b.relatedAppointmentId = Number(a.consulta_id);
  }
  return b;
}

const txRows = (b: Record<string, any>) =>
  rows(
    ["Tipo", b.type ? TYPE_PT[b.type] : undefined],
    ["Descrição", b.description],
    ["Valor", b.amount !== undefined ? brl(b.amount) : undefined],
    ["Categoria", b.category],
    ["Data", b.date ? cardDate(b.date) : undefined],
    ["Consulta", b.relatedAppointmentId ? `#${b.relatedAppointmentId}` : undefined],
  );

/** The month's completed sessions for receipts, through the screen's route (own for a psychologist). */
async function receiptItems(ctx: AgentContext, month: string, psychologistId?: number) {
  const q = new URLSearchParams({ month, ...(psychologistId ? { psychologistId: String(psychologistId) } : {}) });
  const res = await callRoute(ctx.auth, { method: "GET", path: `/api/health-receipts?${q}` });
  if (!res.ok) throw new OperationError(routeError(res));
  return res.body as { items: any[]; summary: any };
}

// ── reads ──

export const financeReads: ReadOperation[] = [
  {
    key: "lancamentos",
    kind: "read",
    area: "financeiro",
    roles: FINANCE_ROLES,
    hint: "lançamentos (receitas e despesas) num período, com totais; psicóloga vê só os seus: de, ate [tipo, categoria]",
    params: {
      de: { type: "string", description: "Início do período, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim do período, AAAA-MM-DD", required: true },
      tipo: { type: "string", description: "Só receitas ou só despesas", enum: ["receita", "despesa"] },
      categoria: { type: "string", description: "Só esta categoria" },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/transactions?startDate=${from}&endDate=${to}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const list = (res.body as any[])
        .filter((t) => (!a.tipo || t.type === TYPE_EN[a.tipo]) && (!a.categoria || String(t.category).toLowerCase() === String(a.categoria).toLowerCase()))
        .sort((x, y) => String(y.date).localeCompare(String(x.date)));
      const total = (type: string) => list.filter((t) => t.type === type).reduce((acc, t) => acc + Number(t.amount), 0);
      return {
        periodo: { de: from, ate: to },
        receitas: total("income"),
        despesas: total("expense"),
        saldo: total("income") - total("expense"),
        quantidade: list.length,
        lancamentos: list.slice(0, LIST_LIMIT).map((t) => ({
          id: t.id,
          data: isoDate(t.date),
          tipo: TYPE_PT[t.type] ?? t.type,
          descricao: t.description,
          valor: Number(t.amount),
          categoria: t.category,
          responsavel: t.responsible?.fullName ?? undefined,
        })),
        listaCortada: list.length > LIST_LIMIT,
      };
    },
  },
  {
    key: "recibos_do_mes",
    kind: "read",
    area: "financeiro",
    roles: FINANCE_ROLES,
    hint: "sessões concluídas do mês para o recibo da Receita Saúde: quais já foram marcados como emitidos e o que falta: mes AAAA-MM [psicologa_id]",
    params: {
      mes: { type: "string", description: "Mês, AAAA-MM", required: true },
      psicologa_id: { type: "integer", description: "Só desta psicóloga (admin)" },
    },
    run: async (ctx, a) => {
      const month = monthOf(a.mes);
      const data = await receiptItems(ctx, month, ctx.role === "admin" ? a.psicologa_id : undefined);
      return {
        mes: month,
        resumo: {
          sessoes: data.summary.total,
          emitidos: data.summary.issued,
          pendentes: data.summary.pending,
          comPendencia: data.summary.withIssues,
          valorEmitido: data.summary.issuedAmount,
        },
        sessoes: data.items.slice(0, LIST_LIMIT).map((i) => ({
          consulta_id: i.appointmentId,
          data: i.date,
          paciente: i.patientName,
          psicologa: i.psychologist?.name,
          valorSugerido: i.suggestedAmount ?? undefined,
          emitido: i.receipt ? { valor: i.receipt.amount } : undefined,
          pagaPeloResponsavel: i.payer?.isGuardian || undefined,
          falta: i.receipt ? undefined : (i.issues as string[]).map((x) => RECEIPT_ISSUES[x] ?? x),
        })),
        listaCortada: data.items.length > LIST_LIMIT,
        aviso: "O recibo em si é emitido no app Receita Saúde; aqui só se marca como emitido. CPFs ficam na tela.",
      };
    },
  },
  {
    key: "repasses",
    kind: "read",
    area: "financeiro",
    roles: ["admin"],
    feature: "commissions",
    hint: "repasses gerados (id, psicóloga, período, valor, situação) [psicologa_id, situacao, de, ate]",
    params: {
      psicologa_id: { type: "integer", description: "Só desta psicóloga" },
      situacao: { type: "string", description: "Situação", enum: ["pendente", "pago", "cancelado"] },
      de: { type: "string", description: "Período a partir de, AAAA-MM-DD" },
      ate: { type: "string", description: "Período até, AAAA-MM-DD" },
    },
    run: async (ctx, a) => {
      const status = a.situacao ? Object.entries(PAYOUT_STATUS).find(([, pt]) => pt === a.situacao)?.[0] : undefined;
      const q = new URLSearchParams({
        ...(a.psicologa_id ? { psychologistId: String(a.psicologa_id) } : {}),
        ...(status ? { status } : {}),
        ...(a.de ? { periodStart: isoDay(a.de, "de") } : {}),
        ...(a.ate ? { periodEnd: isoDay(a.ate, "ate") } : {}),
      });
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/admin/commissions?${q}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const list = res.body as any[];
      return {
        repasses: list.slice(0, LIST_LIMIT).map((c) => ({
          id: c.id,
          psicologa: c.psychologistName,
          periodo: `${isoDate(c.periodStart)} a ${isoDate(c.periodEnd)}`,
          reservas: c.totalBookings,
          valorSalas: Number(c.totalRoomsValue),
          repasse: Number(c.totalRepasse),
          situacao: PAYOUT_STATUS[c.status] ?? c.status,
          pagoEm: c.paymentDate ? isoDate(c.paymentDate) : undefined,
        })),
        listaCortada: list.length > LIST_LIMIT,
      };
    },
  },
  {
    key: "previa_repasse",
    kind: "read",
    area: "financeiro",
    roles: ["admin"],
    feature: "commissions",
    hint: "calcula o repasse de uma psicóloga num período, sem gravar: psicologa_id|psicologa, de, ate",
    params: {
      psicologa_id: { type: "integer", description: "Id da psicóloga" },
      psicologa: { type: "string", description: "Nome da psicóloga" },
      de: { type: "string", description: "Início, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim, AAAA-MM-DD", required: true },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const id = await resolvePsychologist(ctx, a);
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/admin/commissions/preview?psychologistId=${id}&periodStart=${from}&periodEnd=${to}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const names = await psychologistNames(ctx.companyId);
      return {
        psicologa: names.get(id),
        periodo: { de: from, ate: to },
        reservas: res.body.totalBookings,
        valorSalas: res.body.totalRoomsValue,
        repasse: res.body.totalRepasse,
      };
    },
  },
];

// ── writes ──

export const financeWrites: WriteOperation[] = [
  {
    key: "criar_lancamento",
    kind: "write",
    area: "financeiro",
    roles: FINANCE_ROLES,
    hint: "registra receita ou despesa (fica no seu nome): tipo, descricao, valor, categoria, [data=hoje, consulta_id]",
    params: {
      ...TX_PARAMS,
      tipo: { ...TX_PARAMS.tipo, required: true },
      descricao: { ...TX_PARAMS.descricao, required: true },
      valor: { ...TX_PARAMS.valor, required: true },
      categoria: { ...TX_PARAMS.categoria, required: true },
    },
    prepare: async (ctx, a) => {
      const body = await txBody(ctx, { ...a, data: a.data ?? ctx.today });
      return {
        request: { method: "POST", path: "/api/transactions", body },
        card: {
          title: body.type === "income" ? "Nova receita" : "Nova despesa",
          tone: "default",
          icon: "money",
          rows: txRows(body),
          confirmLabel: "Registrar",
          cancelLabel: "Cancelar",
        },
        done: `${body.type === "income" ? "Receita" : "Despesa"} de ${brl(body.amount)} registrada.`,
        invalidates: TX_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.id ? `${done} (id ${body.id})` : done),
  },
  {
    key: "editar_lancamento",
    kind: "write",
    area: "financeiro",
    roles: FINANCE_ROLES,
    hint: "corrige um lançamento (psicóloga só os seus): lancamento_id, [tipo, descricao, valor, categoria, data, consulta_id]",
    params: {
      lancamento_id: { type: "integer", description: "Id do lançamento (vem de lancamentos)", required: true },
      ...TX_PARAMS,
    },
    prepare: async (ctx, a) => {
      const tx = await ownTransaction(ctx, a.lancamento_id);
      const body = await txBody(ctx, a);
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar no lançamento.");
      return {
        request: { method: "PUT", path: `/api/transactions/${tx.id}`, body },
        card: {
          title: "Corrigir lançamento",
          tone: "default",
          icon: "money",
          rows: [
            { label: "Lançamento", value: `${tx.description} · ${brl(tx.amount)} · ${dmy(String(tx.date))}` },
            ...txRows(body),
          ],
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: "Lançamento corrigido.",
        invalidates: TX_KEYS,
      };
    },
  },
  {
    key: "marcar_recibo_emitido",
    kind: "write",
    area: "financeiro",
    roles: FINANCE_ROLES,
    hint: "marca que o recibo da Receita Saúde de uma sessão concluída já foi emitido: consulta_id, [valor=valor sugerido]",
    params: {
      consulta_id: { type: "integer", description: "Id da sessão (vem de recibos_do_mes)", required: true },
      valor: { type: "string", description: "Valor do recibo em reais" },
    },
    prepare: async (ctx, a) => {
      const appt = await storage.getAppointment(ctx.companyId, Number(a.consulta_id));
      if (!appt) throw new OperationError("Sessão não encontrada. Use recibos_do_mes.");
      const data = await receiptItems(ctx, isoDate(appt.date).slice(0, 7));
      const item = data.items.find((i) => i.appointmentId === appt.id);
      if (!item) throw new OperationError("Essa sessão não está concluída (ou não é sua).");
      if (item.receipt) throw new OperationError("O recibo dessa sessão já está marcado como emitido.");
      if (!item.payer || item.issues.includes("no_patient_cpf") || item.issues.includes("no_payer_cpf") || item.issues.includes("patient_not_found") || item.issues.includes("ambiguous")) {
        const falta = (item.issues as string[]).map((x) => RECEIPT_ISSUES[x] ?? x).join("; ");
        throw new OperationError(`Antes de marcar, resolva no cadastro: ${falta || "dados de quem pagou"}.`);
      }
      const amount = a.valor !== undefined ? amountOf(a.valor) : item.suggestedAmount;
      if (!amount) throw new OperationError("Falta o valor do recibo (valor).");
      return {
        request: { method: "POST", path: "/api/health-receipts", body: { appointmentId: appt.id, amount } },
        card: {
          title: "Recibo emitido na Receita Saúde",
          tone: "default",
          icon: "money",
          rows: rows(
            ["Sessão", `${item.patientName} · ${cardDate(item.date)}, ${item.startTime}`],
            ["Pagou", item.payer.isGuardian ? `${item.payer.name} (responsável)` : item.payer.name],
            ["Valor", brl(amount)],
            ["Lembrete", "confirme só depois de emitir no app Receita Saúde"],
          ),
          confirmLabel: "Marcar como emitido",
          cancelLabel: "Cancelar",
        },
        done: `Recibo de ${item.patientName} (${dmy(item.date)}) marcado como emitido.`,
        invalidates: RECEIPT_KEYS,
      };
    },
  },
  {
    key: "gerar_repasse",
    kind: "write",
    area: "financeiro",
    roles: ["admin"],
    feature: "commissions",
    hint: "gera o repasse de uma psicóloga num período (mostra a prévia no cartão): psicologa_id|psicologa, de, ate",
    params: {
      psicologa_id: { type: "integer", description: "Id da psicóloga" },
      psicologa: { type: "string", description: "Nome da psicóloga" },
      de: { type: "string", description: "Início, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim, AAAA-MM-DD", required: true },
    },
    prepare: async (ctx, a) => {
      const { from, to } = range(a);
      const id = await resolvePsychologist(ctx, a);
      const [existing, preview, names] = await Promise.all([
        callRoute(ctx.auth, { method: "GET", path: `/api/admin/commissions?psychologistId=${id}&periodStart=${from}&periodEnd=${to}` }),
        callRoute(ctx.auth, { method: "GET", path: `/api/admin/commissions/preview?psychologistId=${id}&periodStart=${from}&periodEnd=${to}` }),
        psychologistNames(ctx.companyId),
      ]);
      if (!preview.ok) throw new OperationError(routeError(preview));
      const same = existing.ok ? (existing.body as any[]).find((c) => isoDate(c.periodStart) === from && isoDate(c.periodEnd) === to) : undefined;
      if (same) throw new OperationError(`Já existe o repasse ${same.id} desta psicóloga para esse período.`);
      const p = preview.body;
      return {
        request: { method: "POST", path: "/api/admin/commissions/generate", body: { psychologistId: id, periodStart: from, periodEnd: to } },
        card: {
          title: "Gerar repasse",
          tone: "default",
          icon: "money",
          rows: rows(
            ["Psicóloga", names.get(id)],
            ["Período", `${dmy(from)} a ${dmy(to)}`],
            ["Reservas", String(p.totalBookings)],
            ["Valor das salas", brl(p.totalRoomsValue)],
            ["Repasse", brl(p.totalRepasse)],
          ),
          confirmLabel: "Gerar",
          cancelLabel: "Cancelar",
        },
        done: `Repasse de ${names.get(id)} gerado: ${brl(p.totalRepasse)} (pendente).`,
        invalidates: PAYOUT_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.id ? `${done} Id ${body.id}.` : done),
  },
  {
    key: "pagar_repasse",
    kind: "write",
    area: "financeiro",
    roles: ["admin"],
    feature: "commissions",
    hint: "registra o pagamento de um repasse: repasse_id, forma (pix, transferência, dinheiro...), [data=hoje, observacao]",
    params: {
      repasse_id: { type: "integer", description: "Id do repasse (vem de repasses)", required: true },
      forma: { type: "string", description: "Como foi pago", required: true },
      data: { type: "string", description: "Dia do pagamento, AAAA-MM-DD" },
      observacao: { type: "string", description: "Observação (opcional)" },
    },
    prepare: async (ctx, a) => {
      const c = await payout(ctx, a.repasse_id);
      if (c.status !== "pending") throw new OperationError(`Esse repasse está ${PAYOUT_STATUS[c.status] ?? c.status}.`);
      const date = a.data !== undefined ? isoDay(a.data) : ctx.today;
      if (date > ctx.today) throw new OperationError("A data do pagamento não pode ser no futuro.");
      const names = await psychologistNames(ctx.companyId);
      const method = String(a.forma).trim().slice(0, 60);
      const notes = a.observacao ? String(a.observacao).slice(0, 300) : undefined;
      return {
        request: { method: "PATCH", path: `/api/admin/commissions/${c.id}/pay`, body: { paymentDate: date, paymentMethod: method, ...(notes ? { paymentNotes: notes } : {}) } },
        card: {
          title: "Pagar repasse",
          tone: "default",
          icon: "money",
          rows: rows(
            ["Psicóloga", names.get(c.psychologistId)],
            ["Período", `${dmy(String(c.periodStart))} a ${dmy(String(c.periodEnd))}`],
            ["Valor", brl(c.totalRepasse)],
            ["Pago em", `${cardDate(date)} · ${method}`],
            ["Observação", notes],
          ),
          confirmLabel: "Registrar pagamento",
          cancelLabel: "Cancelar",
        },
        done: `Pagamento do repasse de ${names.get(c.psychologistId)} registrado.`,
        invalidates: PAYOUT_KEYS,
      };
    },
  },
  {
    key: "cancelar_repasse",
    kind: "write",
    area: "financeiro",
    roles: ["admin"],
    feature: "commissions",
    hint: "cancela um repasse pendente: repasse_id",
    params: { repasse_id: { type: "integer", description: "Id do repasse", required: true } },
    prepare: async (ctx, a) => {
      const c = await payout(ctx, a.repasse_id);
      if (c.status !== "pending") throw new OperationError(`Esse repasse está ${PAYOUT_STATUS[c.status] ?? c.status}.`);
      const names = await psychologistNames(ctx.companyId);
      return {
        request: { method: "PATCH", path: `/api/admin/commissions/${c.id}/cancel` },
        card: {
          title: "Cancelar repasse",
          tone: "warning",
          icon: "money",
          rows: rows(
            ["Psicóloga", names.get(c.psychologistId)],
            ["Período", `${dmy(String(c.periodStart))} a ${dmy(String(c.periodEnd))}`],
            ["Valor", brl(c.totalRepasse)],
          ),
          confirmLabel: "Cancelar repasse",
          cancelLabel: "Manter",
        },
        done: "Repasse cancelado.",
        invalidates: PAYOUT_KEYS,
      };
    },
  },
];
