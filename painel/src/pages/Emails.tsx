import { useState } from "react";
import { Link } from "wouter";
import { AlertOctagon, MailCheck } from "lucide-react";
import { PageHead } from "../components/Layout";
import { Badge, Empty, ErrorBox, Kpi, Loading } from "../components/ui";
import { useEmails } from "../lib/queries";
import { dateTime } from "../lib/format";
import type { EmailKind } from "../lib/types";

const KIND_LABEL: Record<EmailKind, string> = {
  password_reset: "Recuperação de senha",
  admin_invite: "Convite de acesso",
  welcome_trial: "Boas-vindas (teste grátis)",
  welcome_signup: "Boas-vindas (/assinar)",
  renewal_reminder: "Aviso de vencimento",
  payment_overdue: "Mensalidade em aberto",
  care_form: "Formulário de cuidado",
  consent_request: "Pedido de consentimento",
  owner_new_clinic: "Nova clínica em teste (para você)",
  owner_asaas_notice: "Aviso do Asaas (para você)",
  other: "Outro",
};
const kindLabel = (k: string) => KIND_LABEL[k as EmailKind] ?? k;
const PROVIDER_LABEL: Record<string, string> = { gmail: "Gmail", resend: "Resend" };

export function EmailsPage() {
  const [days, setDays] = useState(30);
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const q = useEmails({ days, status, kind });
  const d = q.data;

  return (
    <>
      <PageHead
        title="E-mails"
        sub="Cada e-mail que o sistema tentou enviar: tipo, destinatário (mascarado) e resultado. O conteúdo não é guardado; o histórico fica 180 dias."
      />
      <div className="toolbar">
        <select className="select" style={{ width: 170 }} aria-label="Período" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={1}>Últimas 24 horas</option>
          <option value={7}>Últimos 7 dias</option>
          <option value={30}>Últimos 30 dias</option>
          <option value={180}>Últimos 180 dias</option>
        </select>
        <select className="select" style={{ width: 170 }} aria-label="Resultado" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todos os resultados</option>
          <option value="sent">Enviados</option>
          <option value="failed">Com falha</option>
        </select>
        <select className="select" style={{ width: 260 }} aria-label="Tipo" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Todos os tipos</option>
          {Object.entries(KIND_LABEL).map(([k, label]) => (
            <option key={k} value={k}>{label}</option>
          ))}
        </select>
      </div>

      {q.isError ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : null}
      {!d && q.isLoading ? <Loading /> : null}

      {d ? (
        <>
          <div className="grid grid--kpi">
            <Kpi icon={<MailCheck />} label="Enviados" value={d.totals.sent} note={`No período (${d.days === 1 ? "24 horas" : `${d.days} dias`})`} />
            <Kpi
              icon={<AlertOctagon />}
              label="Com falha"
              value={d.totals.failed}
              tone={d.totals.failed ? "danger" : undefined}
              note={d.totals.failed ? "Veja o motivo na lista abaixo" : "Nenhuma falha no período"}
            />
          </div>

          <div className="card card--flush section-gap">
            {d.rows.length ? (
              <div className="table-wrap">
                <table className="table table--cards">
                  <thead>
                    <tr>
                      <th>Quando</th>
                      <th>Tipo</th>
                      <th>Para</th>
                      <th>Clínica</th>
                      <th>Resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="cell-main nowrap">
                          <div className="row-title">{dateTime(r.createdAt)}</div>
                        </td>
                        <td data-label="Tipo">{kindLabel(r.kind)}</td>
                        <td data-label="Para" style={{ wordBreak: "break-all" }}>{r.recipient}</td>
                        <td data-label="Clínica">
                          {r.company ? <Link href={`/clinicas/${r.company.id}`}>{r.company.name}</Link> : <span className="muted">—</span>}
                        </td>
                        <td data-label="Resultado">
                          <div>
                            <Badge tone={r.status === "sent" ? "success" : "danger"}>{r.status === "sent" ? "Enviado" : "Falhou"}</Badge>
                            <div className="cell-sub">via {PROVIDER_LABEL[r.provider] ?? r.provider}</div>
                            {r.error ? <div className="cell-sub" style={{ color: "var(--danger-ink)", wordBreak: "break-word" }}>{r.error}</div> : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>Nenhum e-mail no período com esses filtros.</Empty>
            )}
          </div>
          {d.rows.length === 500 ? <p className="muted" style={{ marginTop: 8 }}>Mostrando os 500 mais recentes. Use os filtros para ver outros.</p> : null}
        </>
      ) : null}
    </>
  );
}
