import { useMemo, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlarmClock, CalendarClock, MessageCircle, Phone, UserCheck } from "lucide-react";
import {
  CARD_FIELD_LABEL,
  MODALITY_LABEL,
  phoneDigits,
  whatsappLink,
  type CrmLeadDto,
  type CrmPipelineDto,
  type CrmSettingsDto,
  type CrmStageDto,
} from "@shared/crm";
import { toneClasses } from "@/components/cp/status";
import { cn } from "@/lib/utils";
import { TagChip, ToneDot } from "./bits";
import { brl, daysSince, formatDateTime, since } from "./api";
import { customValueText } from "./LeadFields";

// Kanban: one column per stage, cards dragged between and within columns (@dnd-kit, like
// CuidadosTab). Dropping in a "lost" column asks for the reason first (onMove decides).

export type MoveRequest = { lead: CrmLeadDto; stage: CrmStageDto; beforeId: number | null };

type Columns = Record<number, number[]>;

function buildColumns(stages: CrmStageDto[], leads: CrmLeadDto[]): Columns {
  const cols: Columns = {};
  for (const s of stages) cols[s.id] = [];
  for (const l of [...leads].sort((a, b) => a.position - b.position || a.id - b.id)) cols[l.stageId]?.push(l.id);
  return cols;
}

export function Board({
  settings,
  pipeline,
  leads,
  readOnly,
  onOpen,
  onMove,
}: {
  settings: CrmSettingsDto;
  pipeline: CrmPipelineDto;
  leads: CrmLeadDto[];
  readOnly: boolean;
  onOpen: (lead: CrmLeadDto) => void;
  onMove: (m: MoveRequest) => void;
}) {
  const stages = useMemo(
    () => settings.stages.filter((s) => s.pipelineId === pipeline.id && !s.archivedAt).sort((a, b) => a.position - b.position),
    [settings.stages, pipeline.id],
  );
  const byId = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const base = useMemo(() => buildColumns(stages, leads), [stages, leads]);
  // While dragging, the columns follow the pointer; afterwards the server's order takes over
  const [drag, setDrag] = useState<{ id: number; cols: Columns } | null>(null);
  const cols = drag?.cols ?? base;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const columnOf = (id: string | number, c: Columns): number | null => {
    const key = String(id);
    if (key.startsWith("stage-")) return Number(key.slice(6));
    const leadId = Number(key);
    for (const [sid, ids] of Object.entries(c)) if (ids.includes(leadId)) return Number(sid);
    return null;
  };

  const onDragStart = (e: DragStartEvent) => setDrag({ id: Number(e.active.id), cols: base });

  const onDragOver = (e: DragOverEvent) => {
    if (!drag || !e.over) return;
    const from = columnOf(e.active.id, drag.cols);
    const to = columnOf(e.over.id, drag.cols);
    if (from === null || to === null || from === to) return;
    const leadId = Number(e.active.id);
    const target = drag.cols[to].filter((x) => x !== leadId);
    const overIndex = String(e.over.id).startsWith("stage-") ? target.length : Math.max(0, target.indexOf(Number(e.over.id)));
    target.splice(overIndex, 0, leadId);
    setDrag({ ...drag, cols: { ...drag.cols, [from]: drag.cols[from].filter((x) => x !== leadId), [to]: target } });
  };

  const onDragEnd = (e: DragEndEvent) => {
    const current = drag;
    setDrag(null);
    if (!current || !e.over) return;
    const leadId = Number(e.active.id);
    const lead = byId.get(leadId);
    const to = columnOf(e.over.id, current.cols);
    if (!lead || to === null) return;
    const list = current.cols[to].filter((x) => x !== leadId);
    let index = current.cols[to].indexOf(leadId);
    if (!String(e.over.id).startsWith("stage-")) {
      // Within the same column: place relative to the card it was dropped on
      const overIdx = list.indexOf(Number(e.over.id));
      if (overIdx !== -1) {
        const oldIdx = base[to]?.indexOf(leadId) ?? -1;
        index = oldIdx !== -1 && oldIdx <= overIdx ? overIdx + 1 : overIdx;
      }
    }
    if (index < 0) index = list.length;
    const beforeId = list[index] ?? null;
    const stage = stages.find((s) => s.id === to)!;
    // Nothing changed
    const oldList = base[lead.stageId] ?? [];
    if (to === lead.stageId && (oldList[oldList.indexOf(leadId) + 1] ?? null) === beforeId) return;
    onMove({ lead, stage, beforeId });
  };

  const active = drag ? byId.get(drag.id) : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={readOnly ? undefined : onDragStart}
      onDragOver={readOnly ? undefined : onDragOver}
      onDragEnd={readOnly ? undefined : onDragEnd}
      onDragCancel={() => setDrag(null)}
    >
      <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-4 sm:mx-0 sm:snap-none sm:gap-4 sm:px-0" aria-label={`Quadro do funil ${pipeline.name}`}>
        {stages.map((stage) => {
          const ids = cols[stage.id] ?? [];
          const items = ids.map((id) => byId.get(id)).filter(Boolean) as CrmLeadDto[];
          const total = items.reduce((sum, l) => sum + (l.estimatedValue ? Number(l.estimatedValue) : 0), 0);
          return (
            <Column key={stage.id} stage={stage} count={items.length} total={total}>
              <SortableContext items={ids.map(String)} strategy={verticalListSortingStrategy}>
                {items.map((lead) => (
                  <SortableCard key={lead.id} lead={lead} stage={stage} settings={settings} pipeline={pipeline} readOnly={readOnly} onOpen={onOpen} />
                ))}
              </SortableContext>
            </Column>
          );
        })}
      </div>
      <DragOverlay>
        {active ? (
          <div className="w-[272px] rotate-1">
            <LeadCard lead={active} stage={stages.find((s) => s.id === active.stageId)!} settings={settings} pipeline={pipeline} dragging />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function Column({ stage, count, total, children }: { stage: CrmStageDto; count: number; total: number; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage-${stage.id}` });
  return (
    <section
      ref={setNodeRef}
      aria-label={`Raia ${stage.name}, ${count} ${count === 1 ? "lead" : "leads"}`}
      className={cn("flex w-[min(288px,85vw)] shrink-0 snap-start flex-col rounded-2xl border border-cp-divider bg-cp-surface/70 p-2", isOver && "ring-2 ring-cp-action/40")}
    >
      <header className={cn("mb-2 rounded-xl px-3 py-2", toneClasses[stage.tone].row)}>
        <div className="flex items-center gap-2">
          <ToneDot tone={stage.tone} />
          <h3 className="flex-1 truncate text-[14px] font-semibold text-cp-ink">{stage.name}</h3>
          <span className="rounded-full bg-white/80 px-2 text-[12px] font-medium text-cp-muted">{count}</span>
        </div>
        {(total > 0 || stage.kind !== "open") && (
          <p className="mt-0.5 text-[12px] text-cp-muted">
            {stage.kind === "won" ? "Ganho" : stage.kind === "lost" ? "Perdido" : null}
            {stage.kind !== "open" && total > 0 ? " · " : null}
            {total > 0 ? brl(total) : null}
          </p>
        )}
      </header>
      <div className="flex min-h-[120px] flex-1 flex-col gap-2">{children}</div>
    </section>
  );
}

function SortableCard(props: { lead: CrmLeadDto; stage: CrmStageDto; settings: CrmSettingsDto; pipeline: CrmPipelineDto; readOnly: boolean; onOpen: (l: CrmLeadDto) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: String(props.lead.id), disabled: props.readOnly });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn(isDragging && "opacity-40")} {...attributes} {...listeners}>
      <LeadCard {...props} />
    </div>
  );
}

export function LeadCard({
  lead,
  stage,
  settings,
  pipeline,
  onOpen,
  dragging,
}: {
  lead: CrmLeadDto;
  stage: CrmStageDto;
  settings: CrmSettingsDto;
  pipeline: CrmPipelineDto;
  onOpen?: (l: CrmLeadDto) => void;
  dragging?: boolean;
}) {
  const show = new Set(pipeline.cardFields);
  const tags = settings.tags.filter((t) => lead.tagIds.includes(t.id));
  const source = settings.options.find((o) => o.id === lead.sourceId);
  const overdue = lead.nextActionAt && new Date(lead.nextActionAt).getTime() < Date.now();
  const stale = stage.staleDays && stage.kind === "open" && daysSince(lead.stageEnteredAt) >= stage.staleDays;
  const fields = settings.fields.filter((f) => !f.archivedAt && (f.showOnCard || show.has(`field:${f.id}`)) && (f.pipelineId === null || f.pipelineId === pipeline.id));
  const wa = whatsappLink(lead.phone);

  return (
    <article
      className={cn(
        "group rounded-xl border border-cp-divider bg-white p-3 text-left shadow-sm transition hover:border-cp-border hover:shadow",
        dragging && "shadow-lg",
        overdue && "border-l-4 border-l-cp-danger",
      )}
    >
      <button type="button" onClick={() => onOpen?.(lead)} className="block w-full text-left focus-visible:outline-none" aria-label={`Abrir ${lead.name}`}>
        <div className="flex items-start gap-2">
          <p className="flex-1 break-words text-[14px] font-semibold leading-snug text-cp-ink">{lead.name}</p>
          {lead.patientId && <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-cp-success" aria-label="Já é paciente" />}
        </div>
        {show.has("interest") && lead.interest && <p className="mt-1 line-clamp-2 text-[13px] text-cp-muted">{lead.interest}</p>}
        <div className="mt-2 space-y-1 text-[12px] text-cp-muted">
          {show.has("phone") && lead.phone && <p>{lead.phone}</p>}
          {show.has("source") && source && <p>{CARD_FIELD_LABEL.source}: {source.label}</p>}
          {show.has("modality") && lead.modality && <p>{MODALITY_LABEL[lead.modality]}</p>}
          {show.has("estimatedValue") && lead.estimatedValue && <p className="font-medium text-cp-ink">{brl(lead.estimatedValue)}</p>}
          {fields.map((f) => {
            const text = customValueText(f, lead.customValues[String(f.id)]);
            return text ? (
              <p key={f.id} className="truncate">
                {f.label}: {text}
              </p>
            ) : null;
          })}
        </div>
        {show.has("tags") && tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {tags.map((t) => (
              <TagChip key={t.id} tag={t} />
            ))}
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
          {show.has("nextAction") && lead.nextActionAt && (
            <span className={cn("inline-flex items-center gap-1", overdue ? "font-medium text-cp-danger" : "text-cp-muted")}>
              <CalendarClock className="h-3.5 w-3.5" />
              {overdue ? "Atrasado · " : ""}
              {formatDateTime(lead.nextActionAt)}
            </span>
          )}
          {show.has("timeInStage") && (
            <span className={cn("inline-flex items-center gap-1", stale ? "font-medium text-cp-warning" : "text-cp-subtle")} title="Tempo nesta raia">
              <AlarmClock className="h-3.5 w-3.5" />
              {since(lead.stageEnteredAt).replace("há ", "")}
              {stale ? " parado" : ""}
            </span>
          )}
        </div>
      </button>
      {(wa || phoneDigits(lead.phone)) && !dragging && (
        <div className="mt-2 flex gap-1 border-t border-cp-divider pt-2 opacity-80 group-hover:opacity-100">
          {wa && (
            <a
              href={wa}
              target="_blank"
              rel="noreferrer"
              onPointerDown={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-cp-sage-ink hover:bg-cp-sage-soft"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </a>
          )}
          <a
            href={`tel:${phoneDigits(lead.phone)}`}
            onPointerDown={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-cp-action hover:bg-cp-action-soft"
          >
            <Phone className="h-3.5 w-3.5" /> Ligar
          </a>
        </div>
      )}
    </article>
  );
}
