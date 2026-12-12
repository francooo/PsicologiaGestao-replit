import { useEffect, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Archive, ArchiveRestore, ArrowLeft, Columns3, GripVertical, LayoutList, ListChecks, Loader2, Plus, Settings2, Signpost, Star, Tags, Trash2 } from "lucide-react";
import {
  CARD_FIELDS,
  CARD_FIELD_LABEL,
  FIELD_TYPES,
  FIELD_TYPE_LABEL,
  STAGE_KINDS,
  STAGE_KIND_LABEL,
  type CrmFieldDto,
  type CrmFieldType,
  type CrmOptionType,
  type CrmSettingsDto,
  type CrmStageDto,
  type CrmTone,
  type StageKind,
} from "@shared/crm";
import Sidebar from "@/components/sidebar";
import MobileNav from "@/components/mobile-nav";
import { PageHeader, cpButton } from "@/components/cp/PageHeader";
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { crmRefresh, crmSend, useCrmSettings } from "@/components/crm/api";
import { TagChip, ToneMenu, ToneSwatchPicker } from "@/components/crm/bits";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FieldShell } from "@/components/crm/LeadFields";

const tabTrigger = cn(
  "flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-[14px] font-medium transition-all sm:px-4 sm:text-[15px]",
  "text-cp-ink hover:bg-cp-hover data-[state=active]:bg-cp-sage-soft data-[state=active]:text-cp-sage-ink data-[state=active]:shadow-none",
);

const card = "rounded-2xl border border-cp-divider bg-white p-5 shadow-[0_10px_40px_-20px_rgba(36,54,71,0.18)] sm:p-6";

/** A mutation that reloads the CRM and toasts errors. */
function useCrmAction<T>(fn: (v: T) => Promise<unknown>, success?: string) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      crmRefresh();
      if (success) toast({ title: success });
    },
    onError: (e) => toast({ title: "Não foi possível salvar", description: errorMessage(e), variant: "destructive" }),
  });
}

export default function CrmSettingsPage() {
  const { data: settings, isLoading, error } = useCrmSettings(null);
  const [pipelineId, setPipelineId] = useState<number | null>(null);

  useEffect(() => {
    if (!settings) return;
    if (pipelineId === null || !settings.pipelines.some((p) => p.id === pipelineId)) {
      const active = settings.pipelines.filter((p) => !p.archivedAt);
      setPipelineId((active.find((p) => p.isDefault) ?? active[0] ?? settings.pipelines[0])?.id ?? null);
    }
  }, [settings, pipelineId]);

  return (
    <div className="flex h-screen bg-cp-bg">
      <Sidebar />
      <div className="ml-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pt-16 md:ml-64 md:pt-0">
        <MobileNav />
        <main className="p-4 sm:px-7 sm:py-6">
          <PageHeader
            title="Personalizar o CRM"
            icon={Settings2}
            subtitle="Funis, raias, tags, origens e campos do seu CRM. Só você vê e usa esta configuração."
            actions={
              <Link href="/crm" className={cpButton.secondary}>
                <ArrowLeft className="h-4 w-4" /> Voltar ao quadro
              </Link>
            }
          />
          {isLoading || !settings ? (
            error ? (
              <InfoBanner variant="danger" className="mt-6">
                {errorMessage(error)}
              </InfoBanner>
            ) : (
              <div className="flex justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
              </div>
            )
          ) : (
            <Tabs defaultValue="pipelines" className="mt-6 max-w-5xl">
              <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto rounded-2xl border border-cp-divider bg-white p-1.5 shadow-[0_10px_40px_-22px_rgba(36,54,71,0.2)]">
                <TabsTrigger value="pipelines" className={tabTrigger}>
                  <Columns3 className="h-4 w-4" /> Funis e raias
                </TabsTrigger>
                <TabsTrigger value="card" className={tabTrigger}>
                  <LayoutList className="h-4 w-4" /> Cartão
                </TabsTrigger>
                <TabsTrigger value="tags" className={tabTrigger}>
                  <Tags className="h-4 w-4" /> Tags
                </TabsTrigger>
                <TabsTrigger value="options" className={tabTrigger}>
                  <Signpost className="h-4 w-4" /> Origens e perdas
                </TabsTrigger>
                <TabsTrigger value="fields" className={tabTrigger}>
                  <ListChecks className="h-4 w-4" /> Campos
                </TabsTrigger>
              </TabsList>
              <TabsContent value="pipelines" className="mt-5">
                <PipelinesSection settings={settings} pipelineId={pipelineId} onPipeline={setPipelineId} />
              </TabsContent>
              <TabsContent value="card" className="mt-5">
                {pipelineId && <CardFieldsSection settings={settings} pipelineId={pipelineId} onPipeline={setPipelineId} />}
              </TabsContent>
              <TabsContent value="tags" className="mt-5">
                <TagsSection settings={settings} />
              </TabsContent>
              <TabsContent value="options" className="mt-5 grid gap-6 lg:grid-cols-2">
                <OptionsSection settings={settings} type="source" title="Origens" hint="De onde os leads chegam (Instagram, indicação…)." />
                <OptionsSection settings={settings} type="lost_reason" title="Motivos de perda" hint="Pedidos ao marcar um lead como perdido." />
              </TabsContent>
              <TabsContent value="fields" className="mt-5">
                <FieldsSection settings={settings} />
              </TabsContent>
            </Tabs>
          )}
        </main>
      </div>
    </div>
  );
}

function SectionTitle({ icon: Icon, title, hint, action }: { icon: typeof Tags; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-[18px] font-semibold text-cp-ink">
          <Icon className="h-5 w-5 text-cp-muted" /> {title}
        </h2>
        {hint && <p className="text-[14px] text-cp-muted">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

// ---------------- reorderable rows ----------------

function SortableRows<T extends { id: number }>({ items, onReorder, render }: { items: T[]; onReorder: (ids: number[]) => void; render: (item: T) => ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const [order, setOrder] = useState(items.map((i) => i.id));
  useEffect(() => setOrder(items.map((i) => i.id)), [items]);
  const byId = new Map(items.map((i) => [i.id, i]));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const next = arrayMove(order, order.indexOf(Number(e.active.id)), order.indexOf(Number(e.over.id)));
    setOrder(next);
    onReorder(next);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={order.map(String)} strategy={verticalListSortingStrategy}>
        <ul className="space-y-2">
          {order.map((id) => {
            const item = byId.get(id);
            return item ? (
              <SortableRow key={id} id={id}>
                {render(item)}
              </SortableRow>
            ) : null;
          })}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({ id, children }: { id: number; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: String(id) });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn("flex items-start gap-2 rounded-xl border border-cp-divider bg-white p-2", isDragging && "z-10 shadow-lg")}>
      <button type="button" className="mt-2 cursor-grab touch-none rounded p-1 text-cp-subtle hover:bg-cp-hover" aria-label="Arrastar para reordenar" {...attributes} {...listeners}>
        <GripVertical className="h-4 w-4" />
      </button>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

/** Text input that saves on blur / Enter when changed. */
function InlineName({ value, onSave, label, disabled }: { value: string; onSave: (v: string) => void; label: string; disabled?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    const t = v.trim();
    if (t && t !== value) onSave(t);
    else setV(value);
  };
  return (
    <Input
      value={v}
      aria-label={label}
      disabled={disabled}
      maxLength={80}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
      className="h-9"
    />
  );
}

// ---------------- Funis e raias ----------------

function PipelinesSection({ settings, pipelineId, onPipeline }: { settings: CrmSettingsDto; pipelineId: number | null; onPipeline: (id: number) => void }) {
  const pipeline = settings.pipelines.find((p) => p.id === pipelineId);
  const stages = settings.stages.filter((s) => s.pipelineId === pipelineId && !s.archivedAt).sort((a, b) => a.position - b.position);
  const archivedStages = settings.stages.filter((s) => s.pipelineId === pipelineId && s.archivedAt);
  const [newPipeline, setNewPipeline] = useState("");
  const [archiving, setArchiving] = useState<CrmStageDto | null>(null);

  const createPipeline = useCrmAction((name: string) => crmSend<{ id: number }>("POST", "/pipelines", { name }).then((r) => onPipeline(r.id)), "Funil criado");
  const updatePipeline = useCrmAction((b: Record<string, unknown>) => crmSend("PATCH", `/pipelines/${pipelineId}`, b));
  const pipelineArchive = useCrmAction((action: "archive" | "restore") => crmSend("POST", `/pipelines/${pipelineId}/${action}`));
  const addStage = useCrmAction(() => crmSend("POST", "/stages", { pipelineId, name: "Nova raia", tone: "info", kind: "open" }));
  const updateStage = useCrmAction(({ id, ...b }: { id: number } & Record<string, unknown>) => crmSend("PATCH", `/stages/${id}`, b));
  const reorderStages = useCrmAction((ids: number[]) => crmSend("PATCH", "/stages-order", { pipelineId, ids }));
  const restoreStage = useCrmAction((id: number) => crmSend("POST", `/stages/${id}/restore`));

  return (
    <section className={card}>
      <SectionTitle icon={Columns3} title="Funis e raias" hint="Cada funil tem suas raias (colunas do quadro). Arraste para mudar a ordem." />

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select value={pipelineId ? String(pipelineId) : ""} onValueChange={(v) => onPipeline(Number(v))}>
          <SelectTrigger className="h-10 w-full sm:w-auto sm:min-w-[240px]" aria-label="Funil">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {settings.pipelines.map((p) => (
              <SelectItem key={p.id} value={String(p.id)}>
                {p.name}
                {p.isDefault ? " (principal)" : ""}
                {p.archivedAt ? " (arquivado)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <form
          className="flex min-w-0 flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (newPipeline.trim()) createPipeline.mutate(newPipeline.trim(), { onSuccess: () => setNewPipeline("") });
          }}
        >
          <Input value={newPipeline} onChange={(e) => setNewPipeline(e.target.value)} placeholder="Novo funil (ex.: Grupo terapêutico)" maxLength={80} className="h-10" />
          <button type="submit" className={cn(cpButton.secondary, "h-10 shrink-0 px-3")} disabled={!newPipeline.trim() || createPipeline.isPending}>
            <Plus className="h-4 w-4" /> <span className="hidden sm:inline">Criar funil</span>
          </button>
        </form>
      </div>

      {pipeline && (
        <div className="mt-5 space-y-4 border-t border-cp-divider pt-5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[200px] flex-1">
              <InlineName label="Nome do funil" value={pipeline.name} onSave={(name) => updatePipeline.mutate({ name })} disabled={!!pipeline.archivedAt} />
            </div>
            {!pipeline.isDefault && !pipeline.archivedAt && (
              <button type="button" className={cn(cpButton.secondary, "h-9 px-3 text-[13px]")} onClick={() => updatePipeline.mutate({ isDefault: true })}>
                <Star className="h-4 w-4" /> Tornar principal
              </button>
            )}
            <button
              type="button"
              className={cn(cpButton.secondary, "h-9 px-3 text-[13px]")}
              onClick={() => pipelineArchive.mutate(pipeline.archivedAt ? "restore" : "archive")}
            >
              {pipeline.archivedAt ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              {pipeline.archivedAt ? "Restaurar funil" : "Arquivar funil"}
            </button>
          </div>

          {!pipeline.archivedAt && (
            <>
              <div className="hidden grid-cols-[minmax(0,1fr)_auto_10rem_9rem_2.25rem] gap-2 pl-9 pr-2 text-[12px] font-medium uppercase tracking-wide text-cp-subtle md:grid">
                <span>Raia</span>
                <span className="w-[84px]">Cor</span>
                <span>Tipo</span>
                <span>Alerta parado</span>
                <span />
              </div>
              <SortableRows
                items={stages}
                onReorder={(ids) => reorderStages.mutate(ids)}
                render={(s) => <StageRow stage={s} onChange={(b) => updateStage.mutate({ id: s.id, ...b })} onArchive={() => setArchiving(s)} />}
              />
              <button type="button" className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")} onClick={() => addStage.mutate(undefined)} disabled={addStage.isPending}>
                <Plus className="h-4 w-4" /> Adicionar raia
              </button>
              {archivedStages.length > 0 && (
                <div className="text-[13px] text-cp-muted">
                  Arquivadas:{" "}
                  {archivedStages.map((s) => (
                    <button key={s.id} type="button" className="mr-2 underline hover:text-cp-ink" onClick={() => restoreStage.mutate(s.id)}>
                      {s.name} (restaurar)
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
      <ArchiveStageDialog stage={archiving} stages={stages} onClose={() => setArchiving(null)} />
    </section>
  );
}

function StageRow({ stage, onChange, onArchive }: { stage: CrmStageDto; onChange: (b: Record<string, unknown>) => void; onArchive: () => void }) {
  const [stale, setStale] = useState(stage.staleDays ? String(stage.staleDays) : "");
  useEffect(() => setStale(stage.staleDays ? String(stage.staleDays) : ""), [stage.staleDays]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 md:grid-cols-[minmax(0,1fr)_auto_10rem_9rem_2.25rem]">
      <div className="col-span-2 md:col-span-1">
        <InlineName label="Nome da raia" value={stage.name} onSave={(name) => onChange({ name })} />
      </div>
      <div className="col-span-2 flex flex-wrap items-center gap-2 md:contents">
        <ToneMenu value={stage.tone} onChange={(tone: CrmTone) => onChange({ tone })} label="Cor da raia" />
        <Select value={stage.kind} onValueChange={(kind) => onChange({ kind: kind as StageKind })}>
          <SelectTrigger className="h-9 w-[10rem] text-[13px]" aria-label="Tipo da raia">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STAGE_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {STAGE_KIND_LABEL[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {stage.kind === "open" ? (
          <label className="flex items-center gap-1.5 text-[13px] text-cp-muted" title="Avisa no cartão quando o lead fica parado nesta raia">
            <Input
              value={stale}
              onChange={(e) => setStale(e.target.value.replace(/\D/g, "").slice(0, 3))}
              onBlur={() => {
                const n = stale ? Number(stale) : null;
                if (n !== stage.staleDays) onChange({ staleDays: n });
              }}
              inputMode="numeric"
              placeholder="—"
              className="h-9 w-14 text-center"
              aria-label="Dias parado para alertar"
            />
            dias
          </label>
        ) : (
          <span className="hidden text-[13px] text-cp-subtle md:block">—</span>
        )}
        <button type="button" onClick={onArchive} className="ml-auto rounded-lg p-2 text-cp-muted hover:bg-cp-hover md:ml-0" aria-label={`Arquivar a raia ${stage.name}`} title="Arquivar raia">
          <Archive className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function ArchiveStageDialog({ stage, stages, onClose }: { stage: CrmStageDto | null; stages: CrmStageDto[]; onClose: () => void }) {
  const targets = stages.filter((s) => stage && s.id !== stage.id && s.kind !== "lost");
  const [to, setTo] = useState<number | null>(null);
  useEffect(() => setTo(null), [stage]);
  const archive = useCrmAction(() => crmSend("POST", `/stages/${stage!.id}/archive`, { moveToStageId: to }), "Raia arquivada");
  return (
    <Dialog open={!!stage} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <ModalHeader icon={Archive} title="Arquivar raia" description={stage?.name} tone="lavender" />
        <p className="text-[14px] text-cp-muted">Se houver leads nesta raia, eles vão para a raia escolhida abaixo. A raia pode ser restaurada depois.</p>
        <FieldShell label="Mover os leads para">
          <Select value={to ? String(to) : ""} onValueChange={(v) => setTo(Number(v))}>
            <SelectTrigger>
              <SelectValue placeholder="Escolha (só se houver leads)" />
            </SelectTrigger>
            <SelectContent>
              {targets.map((s) => (
                <SelectItem key={s.id} value={String(s.id)}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldShell>
        <DialogFooter className="gap-2">
          <button type="button" className={cpButton.secondary} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={cpButton.primary} disabled={archive.isPending} onClick={() => archive.mutate(undefined, { onSuccess: onClose })}>
            Arquivar
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- Cartão ----------------

function CardFieldsSection({ settings, pipelineId, onPipeline }: { settings: CrmSettingsDto; pipelineId: number; onPipeline: (id: number) => void }) {
  const pipeline = settings.pipelines.find((p) => p.id === pipelineId)!;
  const fields = settings.fields.filter((f) => !f.archivedAt && (f.pipelineId === null || f.pipelineId === pipelineId));
  const save = useCrmAction((cardFields: string[]) => crmSend("PATCH", `/pipelines/${pipelineId}`, { cardFields }));
  const current = new Set(pipeline.cardFields);
  const toggle = (key: string, on: boolean) => {
    const next = new Set(current);
    if (on) next.add(key);
    else next.delete(key);
    save.mutate(Array.from(next));
  };
  const options: [string, string][] = [...CARD_FIELDS.map((k) => [k, CARD_FIELD_LABEL[k]] as [string, string]), ...fields.map((f) => [`field:${f.id}`, f.label] as [string, string])];
  return (
    <section className={card}>
      <SectionTitle
        icon={LayoutList}
        title="O que o cartão mostra"
        hint="Escolha as informações que aparecem em cada cartão do quadro, além do nome."
        action={
          settings.pipelines.filter((p) => !p.archivedAt).length > 1 ? (
            <Select value={String(pipelineId)} onValueChange={(v) => onPipeline(Number(v))}>
              <SelectTrigger className="h-10 w-full sm:w-auto sm:min-w-[220px]" aria-label="Funil">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {settings.pipelines
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          ) : undefined
        }
      />
      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
        {options.map(([key, label]) => (
          <label key={key} className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg px-2 text-[14px] text-cp-ink hover:bg-cp-hover">
            <Checkbox checked={current.has(key)} onCheckedChange={(c) => toggle(key, c === true)} />
            {label}
          </label>
        ))}
      </div>
    </section>
  );
}

// ---------------- Tags ----------------

function TagsSection({ settings }: { settings: CrmSettingsDto }) {
  const [name, setName] = useState("");
  const [tone, setTone] = useState<CrmTone>("info");
  const create = useCrmAction(() => crmSend("POST", "/tags", { name: name.trim(), tone }));
  const update = useCrmAction(({ id, ...b }: { id: number; name?: string; tone?: CrmTone }) => crmSend("PATCH", `/tags/${id}`, b));
  const archive = useCrmAction(({ id, action }: { id: number; action: "archive" | "restore" }) => crmSend("POST", `/tags/${id}/${action}`));
  const active = settings.tags.filter((t) => !t.archivedAt);
  const archived = settings.tags.filter((t) => t.archivedAt);
  return (
    <section className={card}>
      <SectionTitle icon={Tags} title="Tags" hint="Etiquetas para separar e filtrar os leads." />
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate(undefined, { onSuccess: () => setName("") });
        }}
      >
        <div className="flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nova tag" maxLength={80} className="h-10" />
          <button type="submit" className={cn(cpButton.primary, "h-10 px-4")} disabled={!name.trim() || create.isPending}>
            Criar
          </button>
        </div>
        <ToneSwatchPicker value={tone} onChange={setTone} />
      </form>
      <ul className="mt-5 grid gap-2 lg:grid-cols-2">
        {active.map((t) => (
          <li key={t.id} className="flex items-center gap-2 rounded-xl border border-cp-divider p-2">
            <TagChip tag={t} className="hidden max-w-[140px] sm:inline-flex" />
            <div className="min-w-0 flex-1">
              <InlineName label="Nome da tag" value={t.name} onSave={(n) => update.mutate({ id: t.id, name: n })} />
            </div>
            <ToneMenu value={t.tone} onChange={(tn) => update.mutate({ id: t.id, tone: tn })} label="Cor da tag" />
            <button type="button" className="rounded-lg p-2 text-cp-muted hover:bg-cp-hover" aria-label={`Arquivar a tag ${t.name}`} onClick={() => archive.mutate({ id: t.id, action: "archive" })}>
              <Archive className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      {archived.length > 0 && (
        <p className="mt-3 text-[13px] text-cp-muted">
          Arquivadas:{" "}
          {archived.map((t) => (
            <button key={t.id} type="button" className="mr-2 underline hover:text-cp-ink" onClick={() => archive.mutate({ id: t.id, action: "restore" })}>
              {t.name} (restaurar)
            </button>
          ))}
        </p>
      )}
    </section>
  );
}

// ---------------- Origens / motivos ----------------

function OptionsSection({ settings, type, title, hint }: { settings: CrmSettingsDto; type: CrmOptionType; title: string; hint: string }) {
  const [label, setLabel] = useState("");
  const items = settings.options.filter((o) => o.type === type && !o.archivedAt).sort((a, b) => a.position - b.position);
  const archived = settings.options.filter((o) => o.type === type && o.archivedAt);
  const create = useCrmAction(() => crmSend("POST", "/options", { type, label: label.trim() }));
  const update = useCrmAction(({ id, label: l }: { id: number; label: string }) => crmSend("PATCH", `/options/${id}`, { label: l }));
  const reorder = useCrmAction((ids: number[]) => crmSend("PATCH", "/options-order", { ids }));
  const archive = useCrmAction(({ id, action }: { id: number; action: "archive" | "restore" }) => crmSend("POST", `/options/${id}/${action}`));
  return (
    <section className={card}>
      <SectionTitle icon={ListChecks} title={title} hint={hint} />
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (label.trim()) create.mutate(undefined, { onSuccess: () => setLabel("") });
        }}
      >
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Adicionar" maxLength={80} className="h-10" />
        <button type="submit" className={cn(cpButton.primary, "h-10 px-4")} disabled={!label.trim() || create.isPending}>
          Adicionar
        </button>
      </form>
      <SortableRows
        items={items}
        onReorder={(ids) => reorder.mutate(ids)}
        render={(o) => (
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <InlineName label={title} value={o.label} onSave={(l) => update.mutate({ id: o.id, label: l })} />
            </div>
            <button type="button" className="rounded-lg p-2 text-cp-muted hover:bg-cp-hover" aria-label={`Arquivar ${o.label}`} onClick={() => archive.mutate({ id: o.id, action: "archive" })}>
              <Archive className="h-4 w-4" />
            </button>
          </div>
        )}
      />
      {archived.length > 0 && (
        <p className="mt-3 text-[13px] text-cp-muted">
          Arquivados:{" "}
          {archived.map((o) => (
            <button key={o.id} type="button" className="mr-2 underline hover:text-cp-ink" onClick={() => archive.mutate({ id: o.id, action: "restore" })}>
              {o.label} (restaurar)
            </button>
          ))}
        </p>
      )}
    </section>
  );
}

// ---------------- Campos personalizados ----------------

function FieldsSection({ settings }: { settings: CrmSettingsDto }) {
  const [editing, setEditing] = useState<CrmFieldDto | "new" | null>(null);
  const items = settings.fields.filter((f) => !f.archivedAt).sort((a, b) => a.position - b.position);
  const archived = settings.fields.filter((f) => f.archivedAt);
  const reorder = useCrmAction((ids: number[]) => crmSend("PATCH", "/fields-order", { ids }));
  const archive = useCrmAction(({ id, action }: { id: number; action: "archive" | "restore" }) => crmSend("POST", `/fields/${id}/${action}`));
  const pipelineName = (id: number | null) => (id === null ? "Todos os funis" : (settings.pipelines.find((p) => p.id === id)?.name ?? "Funil"));
  return (
    <section className={card}>
      <SectionTitle
        icon={LayoutList}
        title="Campos personalizados"
        hint="Informações extras que você quer guardar de cada lead (ex.: convênio, melhor horário, quem indicou)."
        action={
          <button type="button" className={cn(cpButton.primary, "h-10 px-4")} onClick={() => setEditing("new")}>
            <Plus className="h-4 w-4" /> Novo campo
          </button>
        }
      />
      {items.length === 0 ? (
        <p className="text-[14px] text-cp-muted">Nenhum campo ainda.</p>
      ) : (
        <SortableRows
          items={items}
          onReorder={(ids) => reorder.mutate(ids)}
          render={(f) => (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(f)}>
                <p className="text-[14px] font-medium text-cp-ink">
                  {f.label}
                  {f.required ? " *" : ""}
                </p>
                <p className="text-[12px] text-cp-muted">
                  {FIELD_TYPE_LABEL[f.type]} · {pipelineName(f.pipelineId)}
                  {f.showOnCard ? " · no cartão" : ""}
                </p>
              </button>
              <button type="button" className="rounded-lg p-2 text-cp-muted hover:bg-cp-hover" aria-label={`Arquivar o campo ${f.label}`} onClick={() => archive.mutate({ id: f.id, action: "archive" })}>
                <Archive className="h-4 w-4" />
              </button>
            </div>
          )}
        />
      )}
      {archived.length > 0 && (
        <p className="mt-3 text-[13px] text-cp-muted">
          Arquivados:{" "}
          {archived.map((f) => (
            <button key={f.id} type="button" className="mr-2 underline hover:text-cp-ink" onClick={() => archive.mutate({ id: f.id, action: "restore" })}>
              {f.label} (restaurar)
            </button>
          ))}
        </p>
      )}
      <FieldDialog field={editing} settings={settings} onClose={() => setEditing(null)} />
    </section>
  );
}

function FieldDialog({ field, settings, onClose }: { field: CrmFieldDto | "new" | null; settings: CrmSettingsDto; onClose: () => void }) {
  const isNew = field === "new";
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CrmFieldType>("text");
  const [options, setOptions] = useState<string[]>([]);
  const [newOption, setNewOption] = useState("");
  const [required, setRequired] = useState(false);
  const [showOnCard, setShowOnCard] = useState(false);
  const [pipelineId, setPipelineId] = useState<number | null>(null);

  useEffect(() => {
    if (!field) return;
    const f = field === "new" ? null : field;
    setLabel(f?.label ?? "");
    setType(f?.type ?? "text");
    setOptions(f?.options ?? []);
    setNewOption("");
    setRequired(f?.required ?? false);
    setShowOnCard(f?.showOnCard ?? false);
    setPipelineId(f?.pipelineId ?? null);
  }, [field]);

  const save = useCrmAction(
    () =>
      isNew
        ? crmSend("POST", "/fields", { label: label.trim(), type, options, required, showOnCard, pipelineId })
        : crmSend("PATCH", `/fields/${(field as CrmFieldDto).id}`, { label: label.trim(), options, required, showOnCard, pipelineId }),
    isNew ? "Campo criado" : "Campo salvo",
  );
  const hasOptions = type === "select" || type === "multiselect";
  const addOption = () => {
    const o = newOption.trim();
    if (o && !options.includes(o)) setOptions([...options, o]);
    setNewOption("");
  };

  return (
    <Dialog open={!!field} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <ModalHeader icon={LayoutList} title={isNew ? "Novo campo" : "Editar campo"} tone="action" />
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined, { onSuccess: onClose });
          }}
        >
          <FieldShell label="Nome do campo *">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="Ex.: Convênio" />
          </FieldShell>
          <FieldShell label="Tipo">
            <Select value={type} onValueChange={(v) => setType(v as CrmFieldType)} disabled={!isNew}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FIELD_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {FIELD_TYPE_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!isNew && <p className="text-[12px] text-cp-muted">O tipo não muda depois de criado, para não perder o que já foi preenchido.</p>}
          </FieldShell>
          {hasOptions && (
            <FieldShell label="Opções da lista">
              <div className="flex gap-2">
                <Input
                  value={newOption}
                  onChange={(e) => setNewOption(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addOption();
                    }
                  }}
                  placeholder="Digite e tecle Enter"
                  maxLength={80}
                />
                <button type="button" className={cn(cpButton.secondary, "h-10 px-3")} onClick={addOption}>
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {options.map((o) => (
                  <li key={o} className="inline-flex items-center gap-1 rounded-full bg-cp-hover px-2.5 py-1 text-[13px] text-cp-ink">
                    {o}
                    <button type="button" onClick={() => setOptions(options.filter((x) => x !== o))} aria-label={`Remover ${o}`}>
                      <Trash2 className="h-3 w-3 text-cp-muted" />
                    </button>
                  </li>
                ))}
              </ul>
            </FieldShell>
          )}
          <FieldShell label="Aparece em">
            <Select value={pipelineId ? String(pipelineId) : "all"} onValueChange={(v) => setPipelineId(v === "all" ? null : Number(v))}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os funis</SelectItem>
                {settings.pipelines
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      Só em {p.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </FieldShell>
          <label className="flex items-center justify-between gap-3 text-[14px] text-cp-ink">
            Obrigatório <Switch checked={required} onCheckedChange={setRequired} />
          </label>
          <label className="flex items-center justify-between gap-3 text-[14px] text-cp-ink">
            Mostrar no cartão do quadro <Switch checked={showOnCard} onCheckedChange={setShowOnCard} />
          </label>
          <InfoBanner variant="privacy">Evite campos com informações clínicas (diagnóstico, sintomas). O lugar delas é o prontuário.</InfoBanner>
          <DialogFooter className="gap-2">
            <button type="button" className={cpButton.secondary} onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className={cpButton.primary} disabled={!label.trim() || (hasOptions && options.length === 0) || save.isPending}>
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Salvar
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
