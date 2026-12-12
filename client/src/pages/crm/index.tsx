import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  CalendarClock,
  Columns3,
  Filter,
  List,
  Loader2,
  Plus,
  Search,
  Settings2,
  SquareKanban,
  Target,
  TrendingUp,
  UserPlus,
  Users,
} from "lucide-react";
import { MODALITY_LABEL, type CrmLeadDto, type CrmStageDto } from "@shared/crm";
import Sidebar from "@/components/sidebar";
import MobileNav from "@/components/mobile-nav";
import { PageHeader, cpButton } from "@/components/cp/PageHeader";
import { IconField, InfoBanner } from "@/components/cp/fields";
import { MetricCard } from "@/components/cp/MetricCard";
import { toneClasses } from "@/components/cp/status";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api-error";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { brl, crmRefresh, crmSend, crmUrl, formatDateTime, useCrmLeads, useCrmMembers, useCrmSettings, useCrmSummary, type Owner } from "@/components/crm/api";
import { Board, type MoveRequest } from "@/components/crm/Board";
import { TagChip, TagSelector, ToneDot } from "@/components/crm/bits";
import { ConvertDialog, LostDialog, NewLeadDialog } from "@/components/crm/Dialogs";
import { LeadSheet } from "@/components/crm/LeadSheet";

const ALL = "__all__";

export default function CrmBoardPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isAdmin = user?.role === "admin";

  const [owner, setOwner] = useState<Owner>(null);
  const [pipelineId, setPipelineId] = useState<number | null>(null);
  const [view, setView] = useState<"board" | "list">(() => (localStorage.getItem("crm:view") === "list" ? "list" : "board"));
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [sourceId, setSourceId] = useState<number | null>(null);
  const [overdue, setOverdue] = useState(false);
  const [archived, setArchived] = useState(false);
  const [openLead, setOpenLead] = useState<number | null>(null);
  const [newLead, setNewLead] = useState(false);
  const [lostPending, setLostPending] = useState<MoveRequest | null>(null);
  const [converting, setConverting] = useState<CrmLeadDto | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => localStorage.setItem("crm:view", view), [view]);

  const settingsQ = useCrmSettings(owner);
  const settings = settingsQ.data;
  const members = useCrmMembers(isAdmin);
  const readOnly = settings?.readOnly ?? owner !== null;

  // The main pipeline when nothing is chosen (or the chosen one isn't in this CRM)
  const activePipelines = useMemo(() => (settings?.pipelines ?? []).filter((p) => !p.archivedAt), [settings]);
  useEffect(() => {
    if (!settings) return;
    if (pipelineId === null || !activePipelines.some((p) => p.id === pipelineId)) {
      setPipelineId((activePipelines.find((p) => p.isDefault) ?? activePipelines[0])?.id ?? null);
    }
  }, [settings, activePipelines, pipelineId]);
  const pipeline = activePipelines.find((p) => p.id === pipelineId) ?? null;

  const filters = { q: debouncedQ, tagIds, sourceId, overdue, archived };
  const leadsQ = useCrmLeads(owner, pipelineId, filters);
  const summary = useCrmSummary(owner, pipelineId);
  const leads = leadsQ.data ?? [];
  const leadsKey = crmUrl("/leads", {
    owner,
    pipelineId,
    q: debouncedQ.trim(),
    tagIds: tagIds.length ? tagIds.join(",") : null,
    sourceId,
    overdue: overdue ? "1" : null,
    archived: archived ? "1" : null,
  });

  const move = useMutation({
    mutationFn: (m: MoveRequest & { lostReasonId?: number; lostNote?: string }) =>
      crmSend<CrmLeadDto>("POST", `/leads/${m.lead.id}/move`, { stageId: m.stage.id, beforeId: m.beforeId, lostReasonId: m.lostReasonId, lostNote: m.lostNote }),
    onMutate: (m) => {
      // Optimistic: the card stays where it was dropped while the server confirms
      queryClient.setQueryData<CrmLeadDto[]>([leadsKey], (old) => {
        if (!old) return old;
        const before = m.beforeId ? old.find((l) => l.id === m.beforeId) : null;
        const lastPos = Math.max(0, ...old.filter((l) => l.stageId === m.stage.id).map((l) => l.position));
        return old.map((l) => (l.id === m.lead.id ? { ...l, stageId: m.stage.id, status: m.stage.kind, position: before ? before.position - 0.5 : lastPos + 1 } : l));
      });
    },
    onSuccess: (lead, m) => {
      if (m.stage.kind === "won" && !lead.patientId) setConverting(lead);
    },
    onError: (e) => toast({ title: "Não foi possível mover", description: errorMessage(e), variant: "destructive" }),
    onSettled: () => crmRefresh(),
  });

  const requestMove = (m: MoveRequest) => {
    if (readOnly) return;
    if (m.stage.kind === "lost") setLostPending(m);
    else move.mutate(m);
  };

  const sources = (settings?.options ?? []).filter((o) => o.type === "source" && !o.archivedAt);
  const filterCount = tagIds.length + (sourceId ? 1 : 0) + (overdue ? 1 : 0) + (archived ? 1 : 0);
  const viewing = owner !== null ? members.data?.find((m) => m.userId === owner) : null;
  const s = summary.data;

  return (
    <div className="flex h-screen bg-cp-bg">
      <Sidebar />
      <div className="ml-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pt-16 md:ml-64 md:pt-0">
        <MobileNav />
        <main className="p-4 sm:px-7 sm:py-6">
          <PageHeader
            title="CRM de leads"
            icon={SquareKanban}
            subtitle="Organize quem tem interesse em atendimento, do primeiro contato até virar paciente."
            actions={
              <>
                <Link href="/crm/configuracoes" className={cpButton.secondary}>
                  <Settings2 className="h-4 w-4" /> Personalizar
                </Link>
                {!readOnly && pipeline && (
                  <button type="button" className={cpButton.primary} onClick={() => setNewLead(true)}>
                    <Plus className="h-4 w-4" /> Novo lead
                  </button>
                )}
              </>
            }
          />

          {/* Whose CRM / pipeline / view */}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            {isAdmin && (members.data?.length ?? 0) > 1 && (
              <Select value={owner === null ? "me" : String(owner)} onValueChange={(v) => setOwner(v === "me" ? null : Number(v))}>
                <SelectTrigger className="h-10 w-full bg-white sm:w-auto sm:min-w-[200px]" aria-label="CRM de">
                  <Users className="mr-2 h-4 w-4 text-cp-muted" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="me">Meu CRM</SelectItem>
                  {members.data!
                    .filter((m) => m.userId !== user?.id)
                    .map((m) => (
                      <SelectItem key={m.userId} value={String(m.userId)}>
                        {m.fullName} ({m.openLeads})
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            )}
            {activePipelines.length > 0 && (
              <Select value={pipelineId ? String(pipelineId) : ""} onValueChange={(v) => setPipelineId(Number(v))}>
                <SelectTrigger className="h-10 w-full bg-white sm:w-auto sm:min-w-[220px]" aria-label="Funil">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {activePipelines.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <IconField icon={Search} className="w-full sm:w-auto sm:min-w-[240px] sm:max-w-xs sm:flex-1">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar nome, telefone, e-mail…" className="h-10 bg-white pl-9" />
            </IconField>
            <Popover>
              <PopoverTrigger className={cn(cpButton.secondary, "h-10 px-4 text-[14px]")}>
                <Filter className="h-4 w-4" /> Filtros{filterCount ? ` (${filterCount})` : ""}
              </PopoverTrigger>
              <PopoverContent className="w-80 space-y-4" align="start">
                <div>
                  <p className="mb-1.5 text-[13px] font-medium text-cp-ink">Origem</p>
                  <Select value={sourceId ? String(sourceId) : ALL} onValueChange={(v) => setSourceId(v === ALL ? null : Number(v))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>Todas</SelectItem>
                      {sources.map((o) => (
                        <SelectItem key={o.id} value={String(o.id)}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="mb-1.5 text-[13px] font-medium text-cp-ink">Tags (qualquer uma)</p>
                  <TagSelector tags={(settings?.tags ?? []).filter((t) => !t.archivedAt)} value={tagIds} onChange={setTagIds} />
                </div>
                <label className="flex items-center justify-between gap-3 text-[14px] text-cp-ink">
                  Só follow-up atrasado <Switch checked={overdue} onCheckedChange={setOverdue} />
                </label>
                <label className="flex items-center justify-between gap-3 text-[14px] text-cp-ink">
                  Ver arquivados <Switch checked={archived} onCheckedChange={setArchived} />
                </label>
                {filterCount > 0 && (
                  <button
                    type="button"
                    className="text-[13px] font-medium text-cp-action hover:underline"
                    onClick={() => {
                      setTagIds([]);
                      setSourceId(null);
                      setOverdue(false);
                      setArchived(false);
                    }}
                  >
                    Limpar filtros
                  </button>
                )}
              </PopoverContent>
            </Popover>
            <div className="inline-flex rounded-xl border border-cp-border bg-white p-1 sm:ml-auto" role="radiogroup" aria-label="Visualização">
              {(
                [
                  ["board", "Quadro", Columns3],
                  ["list", "Lista", List],
                ] as const
              ).map(([v, label, Icon]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[14px]", view === v ? "bg-cp-action-soft font-medium text-cp-action" : "text-cp-muted")}
                >
                  <Icon className="h-4 w-4" /> {label}
                </button>
              ))}
            </div>
          </div>

          {readOnly && viewing && (
            <InfoBanner variant="info" className="mt-4" title={`CRM de ${viewing.fullName}`}>
              Somente leitura. Cada pessoa personaliza e trabalha o próprio CRM.
            </InfoBanner>
          )}

          {/* Indicators */}
          {s && (
            <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard icon={<Target className="h-6 w-6 text-cp-action" />} tint="bg-cp-action-soft" label="Leads em aberto" value={s.open} sub={s.openValue > 0 ? `${brl(s.openValue)} estimados` : undefined} />
              <MetricCard icon={<UserPlus className="h-6 w-6 text-cp-lavender-ink" />} tint="bg-cp-lavender-soft" label="Novos no mês" value={s.newThisMonth} />
              <MetricCard
                icon={<TrendingUp className="h-6 w-6 text-cp-sage-ink" />}
                tint="bg-cp-sage-soft"
                label="Conversão do mês"
                value={s.conversionRate === null ? "—" : `${s.conversionRate}%`}
                sub={`${s.wonThisMonth} viraram paciente · ${s.lostThisMonth} perdidos`}
              />
              <FollowUpsCard summary={s} onOpen={(id) => setOpenLead(id)} />
            </div>
          )}

          <div className="mt-6">
            {settingsQ.isLoading || (pipelineId !== null && leadsQ.isLoading) ? (
              <div className="flex justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
              </div>
            ) : settingsQ.error ? (
              <InfoBanner variant="danger">{errorMessage(settingsQ.error)}</InfoBanner>
            ) : !settings || !pipeline ? (
              <InfoBanner variant="info">{readOnly ? "Esta pessoa ainda não usa o CRM." : "Nenhum funil ativo. Crie um em Personalizar."}</InfoBanner>
            ) : view === "board" && !archived ? (
              <>
                {leads.length === 0 && !debouncedQ && filterCount === 0 && !readOnly && (
                  <InfoBanner variant="info" className="mb-4" title="Seu primeiro lead">
                    Clique em <strong>Novo lead</strong> para cadastrar alguém interessado. Depois é só arrastar o cartão entre as raias conforme a conversa avança.
                  </InfoBanner>
                )}
                <Board settings={settings} pipeline={pipeline} leads={leads} readOnly={readOnly} onOpen={(l) => setOpenLead(l.id)} onMove={requestMove} />
              </>
            ) : (
              <LeadTable leads={leads} settings={settings} onOpen={(id) => setOpenLead(id)} />
            )}
          </div>
        </main>
      </div>

      <Sheet open={openLead !== null} onOpenChange={(o) => !o && setOpenLead(null)}>
        {openLead !== null && settings && (
          <LeadSheet
            leadId={openLead}
            settings={settings}
            readOnly={readOnly}
            onMove={(lead, stage) => requestMove({ lead, stage, beforeId: null })}
            onConvert={(lead) => setConverting(lead)}
          />
        )}
      </Sheet>

      {settings && pipelineId !== null && (
        <NewLeadDialog open={newLead} onOpenChange={setNewLead} settings={settings} pipelineId={pipelineId} onCreated={(l) => setOpenLead(l.id)} />
      )}
      {settings && (
        <LostDialog
          pending={lostPending}
          onClose={() => setLostPending(null)}
          settings={settings}
          onConfirm={(reasonId, note) => {
            if (lostPending) move.mutate({ ...lostPending, lostReasonId: reasonId, lostNote: note });
            setLostPending(null);
          }}
        />
      )}
      <ConvertDialog lead={converting} onClose={() => setConverting(null)} />
    </div>
  );
}

function FollowUpsCard({ summary, onOpen }: { summary: NonNullable<ReturnType<typeof useCrmSummary>["data"]>; onOpen: (leadId: number) => void }) {
  const total = summary.overdueTasks + summary.todayTasks;
  const card = (
    <MetricCard
      icon={<CalendarClock className={cn("h-6 w-6", summary.overdueTasks ? "text-cp-danger" : "text-cp-sand-ink")} />}
      tint={summary.overdueTasks ? "bg-cp-danger-soft" : "bg-cp-sand-soft"}
      label="Follow-ups"
      value={total}
      sub={summary.overdueTasks ? `${summary.overdueTasks} atrasados · ${summary.todayTasks} hoje` : `${summary.todayTasks} para hoje`}
      className="h-full text-left"
    />
  );
  if (summary.dueTasks.length === 0) return card;
  const now = Date.now();
  return (
    <Popover>
      <PopoverTrigger className="h-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action">{card}</PopoverTrigger>
      <PopoverContent className="w-80 p-2" align="end">
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {summary.dueTasks.map((t) => {
            const late = new Date(t.dueAt).getTime() < now;
            return (
              <li key={t.id}>
                <button type="button" onClick={() => onOpen(t.leadId)} className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-cp-hover">
                  <p className="text-[14px] font-medium text-cp-ink">{t.leadName}</p>
                  <p className={cn("text-[12px]", late ? "text-cp-danger" : "text-cp-muted")}>
                    {t.title} · {late ? "atrasado · " : ""}
                    {formatDateTime(t.dueAt)}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function LeadTable({ leads, settings, onOpen }: { leads: CrmLeadDto[]; settings: NonNullable<ReturnType<typeof useCrmSettings>["data"]>; onOpen: (id: number) => void }) {
  const [sort, setSort] = useState<"created" | "name" | "next">("created");
  const stageById = new Map<number, CrmStageDto>(settings.stages.map((s) => [s.id, s]));
  const sorted = [...leads].sort((a, b) =>
    sort === "name"
      ? a.name.localeCompare(b.name, "pt-BR")
      : sort === "next"
        ? (a.nextActionAt ?? "9999").localeCompare(b.nextActionAt ?? "9999")
        : b.createdAt.localeCompare(a.createdAt),
  );
  if (leads.length === 0) return <InfoBanner variant="info">Nenhum lead encontrado.</InfoBanner>;
  const now = Date.now();
  const sortBtn = (key: typeof sort, label: string) => (
    <button type="button" onClick={() => setSort(key)} className={cn("font-medium", sort === key ? "text-cp-action" : "text-cp-muted hover:text-cp-ink")}>
      {label}
    </button>
  );
  return (
    <div className="overflow-hidden rounded-2xl border border-cp-divider bg-white">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{sortBtn("name", "Nome")}</TableHead>
            <TableHead>Raia</TableHead>
            <TableHead className="hidden md:table-cell">Origem</TableHead>
            <TableHead className="hidden lg:table-cell">Tags</TableHead>
            <TableHead>{sortBtn("next", "Próximo follow-up")}</TableHead>
            <TableHead className="hidden md:table-cell">{sortBtn("created", "Criado")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((l) => {
            const stage = stageById.get(l.stageId);
            const late = l.nextActionAt && new Date(l.nextActionAt).getTime() < now;
            return (
              <TableRow key={l.id} className="cursor-pointer" onClick={() => onOpen(l.id)}>
                <TableCell>
                  <p className="font-medium text-cp-ink">{l.name}</p>
                  <p className="text-[12px] text-cp-muted">
                    {[l.phone, l.modality ? MODALITY_LABEL[l.modality] : null].filter(Boolean).join(" · ")}
                  </p>
                </TableCell>
                <TableCell>
                  {stage && (
                    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium", toneClasses[stage.tone].badge)}>
                      <ToneDot tone={stage.tone} /> {stage.name}
                    </span>
                  )}
                </TableCell>
                <TableCell className="hidden md:table-cell text-cp-muted">{settings.options.find((o) => o.id === l.sourceId)?.label ?? "—"}</TableCell>
                <TableCell className="hidden lg:table-cell">
                  <div className="flex flex-wrap gap-1">
                    {settings.tags
                      .filter((t) => l.tagIds.includes(t.id))
                      .map((t) => (
                        <TagChip key={t.id} tag={t} />
                      ))}
                  </div>
                </TableCell>
                <TableCell className={cn("text-[13px]", late ? "font-medium text-cp-danger" : "text-cp-muted")}>{l.nextActionAt ? formatDateTime(l.nextActionAt) : "—"}</TableCell>
                <TableCell className="hidden md:table-cell text-[13px] text-cp-muted">{new Date(l.createdAt).toLocaleDateString("pt-BR")}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
