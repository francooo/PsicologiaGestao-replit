import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, ShieldCheck } from "lucide-react";
import { PageHead } from "../components/Layout";
import { Badge, Dialog, Empty, ErrorBox, Kpi, Loading } from "../components/ui";
import { api, qs } from "../lib/api";

// CRM de leads de todas as clínicas — somente leitura. Cada listagem e cada ficha aberta fica
// registrada no log de auditoria da clínica (LGPD).

type OverviewRow = { companyId: number; companyName: string; ownerUserId: number; ownerName: string; total: number; open: number; won: number; lost: number; lastActivity: string | null };
type LeadRow = {
  id: number;
  companyId: number;
  companyName: string;
  ownerName: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: "open" | "won" | "lost";
  stageName: string;
  pipelineName: string;
  sourceLabel: string | null;
  archived: boolean;
  anonymized: boolean;
  patientId: number | null;
  nextActionAt: string | null;
  updatedAt: string;
};
type LeadPage = { total: number; page: number; pageSize: number; leads: LeadRow[] };
type LeadDetail = {
  id: number;
  companyName: string;
  ownerName: string;
  pipelineName: string;
  stageName: string;
  status: string;
  name: string;
  phone: string | null;
  email: string | null;
  sourceLabel: string | null;
  interest: string | null;
  modality: string | null;
  estimatedValue: string | null;
  lostReason: string | null;
  lostNote: string | null;
  tags: { name: string; tone: string }[];
  patientId: number | null;
  archived: boolean;
  anonymized: boolean;
  createdAt: string;
  events: { id: number; type: string; details: Record<string, unknown>; userName: string | null; createdAt: string }[];
  tasks: { id: number; title: string; dueAt: string; doneAt: string | null }[];
};

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "neutral" | "danger" }> = {
  open: { label: "Em andamento", tone: "warning" },
  won: { label: "Virou paciente", tone: "success" },
  lost: { label: "Perdido", tone: "neutral" },
};
const EVENT: Record<string, string> = {
  created: "Lead criado",
  stage_changed: "Mudou de raia",
  note: "Anotação",
  call: "Ligação",
  whatsapp: "WhatsApp",
  email: "E-mail",
  meeting: "Conversa",
  task_done: "Follow-up concluído",
  edited: "Dados alterados",
  converted: "Virou paciente",
  lost: "Perdido",
  reopened: "Reaberto",
  archived: "Arquivado",
  restored: "Restaurado",
  anonymized: "Dados pessoais excluídos",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

export function CrmPage() {
  const overview = useQuery({ queryKey: ["crm-overview"], queryFn: () => api<OverviewRow[]>("/api/platform/crm/overview") });
  const [companyId, setCompanyId] = useState("");
  const [ownerUserId, setOwnerUserId] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);

  const params = { companyId: companyId || undefined, ownerUserId: ownerUserId || undefined, status: status || undefined, q: term || undefined, page: String(page) };
  const leads = useQuery({ queryKey: ["crm-leads", params], queryFn: () => api<LeadPage>(`/api/platform/crm/leads${qs(params)}`), placeholderData: (p) => p });

  const clinics = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of overview.data ?? []) m.set(r.companyId, r.companyName);
    return Array.from(m, ([id, name]) => ({ id, name }));
  }, [overview.data]);
  const people = (overview.data ?? []).filter((r) => !companyId || r.companyId === Number(companyId));
  const totals = (overview.data ?? []).reduce((a, r) => ({ total: a.total + r.total, open: a.open + r.open, won: a.won + r.won, lost: a.lost + r.lost }), { total: 0, open: 0, won: 0, lost: 0 });
  const pages = leads.data ? Math.max(1, Math.ceil(leads.data.total / leads.data.pageSize)) : 1;

  return (
    <>
      <PageHead title="CRM de leads" sub="Leads de todas as clínicas, somente leitura." />
      <div className="alert alert--info" role="note" style={{ marginBottom: 16 }}>
        <ShieldCheck aria-hidden="true" /> Cada listagem e cada lead aberto aqui ficam registrados no log de auditoria da clínica (LGPD). Abra só o necessário.
      </div>

      {overview.isError ? <ErrorBox error={overview.error} onRetry={() => overview.refetch()} /> : null}
      {overview.data ? (
        <div className="grid grid--kpi section-gap">
          <Kpi label="Leads no total" value={totals.total} note={`${people.length} pessoas usando`} />
          <Kpi label="Em andamento" value={totals.open} />
          <Kpi label="Viraram paciente" value={totals.won} />
          <Kpi label="Perdidos" value={totals.lost} />
        </div>
      ) : null}

      {overview.data && overview.data.length > 0 ? (
        <div className="card card--flush section-gap">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Clínica</th>
                  <th>Pessoa</th>
                  <th className="num">Total</th>
                  <th className="num">Abertos</th>
                  <th className="num">Ganhos</th>
                  <th className="num">Perdidos</th>
                  <th>Última atividade</th>
                </tr>
              </thead>
              <tbody>
                {overview.data.map((r) => (
                  <tr
                    key={`${r.companyId}-${r.ownerUserId}`}
                    style={{ cursor: "pointer" }}
                    onClick={() => {
                      setCompanyId(String(r.companyId));
                      setOwnerUserId(String(r.ownerUserId));
                      setPage(1);
                    }}
                  >
                    <td>{r.companyName}</td>
                    <td>{r.ownerName}</td>
                    <td className="num">{r.total}</td>
                    <td className="num">{r.open}</td>
                    <td className="num">{r.won}</td>
                    <td className="num">{r.lost}</td>
                    <td>{when(r.lastActivity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="toolbar">
        <select
          className="select"
          aria-label="Clínica"
          value={companyId}
          onChange={(e) => {
            setCompanyId(e.target.value);
            setOwnerUserId("");
            setPage(1);
          }}
        >
          <option value="">Todas as clínicas</option>
          {clinics.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Pessoa"
          value={ownerUserId}
          onChange={(e) => {
            setOwnerUserId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">Todas as pessoas</option>
          {people.map((p) => (
            <option key={`${p.companyId}-${p.ownerUserId}`} value={p.ownerUserId}>
              {p.ownerName}
              {companyId ? "" : ` (${p.companyName})`}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Situação"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">Todas as situações</option>
          <option value="open">Em andamento</option>
          <option value="won">Viraram paciente</option>
          <option value="lost">Perdidos</option>
        </select>
        <form
          className="input-icon grow"
          style={{ maxWidth: 360 }}
          onSubmit={(e) => {
            e.preventDefault();
            setTerm(search.trim());
            setPage(1);
          }}
        >
          <Search aria-hidden="true" />
          <input className="input" type="search" placeholder="Buscar e tecle Enter" aria-label="Buscar lead" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
      </div>

      {leads.isError ? <ErrorBox error={leads.error} onRetry={() => leads.refetch()} /> : null}
      {leads.isLoading ? <Loading /> : null}
      {leads.data ? (
        <div className="card card--flush">
          {leads.data.leads.length ? (
            <div className="table-wrap">
              <table className="table table--cards">
                <thead>
                  <tr>
                    <th>Lead</th>
                    <th>Clínica / pessoa</th>
                    <th>Funil / raia</th>
                    <th>Situação</th>
                    <th>Origem</th>
                    <th>Atualizado</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.data.leads.map((l) => (
                    <tr key={l.id} style={{ cursor: "pointer" }} onClick={() => setOpen(l.id)}>
                      <td>
                        <div className="row-title">{l.name}</div>
                        <div className="cell-sub">{[l.phone, l.email].filter(Boolean).join(" · ") || "—"}</div>
                      </td>
                      <td>
                        {l.companyName}
                        <div className="cell-sub">{l.ownerName}</div>
                      </td>
                      <td>
                        {l.pipelineName}
                        <div className="cell-sub">{l.stageName}</div>
                      </td>
                      <td>
                        <Badge tone={STATUS[l.status]?.tone ?? "neutral"}>{STATUS[l.status]?.label ?? l.status}</Badge>
                        {l.archived ? <div className="cell-sub">Arquivado</div> : null}
                      </td>
                      <td>{l.sourceLabel ?? "—"}</td>
                      <td>{when(l.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>Nenhum lead encontrado.</Empty>
          )}
        </div>
      ) : null}
      {leads.data && pages > 1 ? (
        <div className="toolbar" style={{ justifyContent: "center", marginTop: 12 }}>
          <button className="btn btn--secondary btn--sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <span className="muted small">
            Página {page} de {pages} · {leads.data.total} leads
          </span>
          <button className="btn btn--secondary btn--sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Próxima
          </button>
        </div>
      ) : null}

      {open !== null ? <LeadDialog id={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function LeadDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useQuery({ queryKey: ["crm-lead", id], queryFn: () => api<LeadDetail>(`/api/platform/crm/leads/${id}`), staleTime: 0 });
  const l = q.data;
  return (
    <Dialog title={l ? l.name : "Lead"} onClose={onClose}>
      {q.isError ? <ErrorBox error={q.error} /> : null}
      {q.isLoading ? <Loading /> : null}
      {l ? (
        <div className="stack">
          <p className="muted small">Somente leitura · acesso registrado na auditoria da clínica.</p>
          <dl className="dl">
            <dt>Clínica</dt>
            <dd>{l.companyName}</dd>
            <dt>Pessoa</dt>
            <dd>{l.ownerName}</dd>
            <dt>Funil / raia</dt>
            <dd>
              {l.pipelineName} · {l.stageName}
            </dd>
            <dt>Situação</dt>
            <dd>
              <Badge tone={STATUS[l.status]?.tone ?? "neutral"}>{STATUS[l.status]?.label ?? l.status}</Badge>
              {l.lostReason ? ` ${l.lostReason}` : ""}
            </dd>
            <dt>Contato</dt>
            <dd>{[l.phone, l.email].filter(Boolean).join(" · ") || "—"}</dd>
            <dt>Origem</dt>
            <dd>{l.sourceLabel ?? "—"}</dd>
            <dt>O que procura</dt>
            <dd>{l.interest ?? "—"}</dd>
            <dt>Tags</dt>
            <dd>{l.tags.map((t) => t.name).join(", ") || "—"}</dd>
            <dt>Criado</dt>
            <dd>{when(l.createdAt)}</dd>
          </dl>
          {l.tasks.length ? (
            <div>
              <h3 className="card__title">Follow-ups</h3>
              <ul className="list">
                {l.tasks.map((t) => (
                  <li key={t.id} className="list__item">
                    {t.doneAt ? "✓ " : ""}
                    {t.title} · {when(t.dueAt)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div>
            <h3 className="card__title">Histórico</h3>
            <ul className="timeline">
              {l.events.map((e) => (
                <li key={e.id}>
                  <b>{EVENT[e.type] ?? e.type}</b>
                  {typeof e.details.text === "string" ? ` — ${e.details.text}` : ""}
                  {e.type === "stage_changed" ? ` — ${String(e.details.from ?? "—")} → ${String(e.details.to ?? "—")}` : ""}
                  <div className="cell-sub">
                    {when(e.createdAt)}
                    {e.userName ? ` · ${e.userName}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
