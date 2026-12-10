import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Sparkles, User, X } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { DurationPicker } from '@/components/agenda/DurationPicker';
import { Screen } from '@/components/ui/Screen';
import { Segmented } from '@/components/ui/Segmented';
import { SelectField } from '@/components/ui/SelectField';
import { TextField } from '@/components/ui/TextField';
import { api, ApiError } from '@/api/client';
import { useAppointments, usePatients, usePsychologists, useRooms } from '@/api/queries';
import { useMyPsychologist } from '@/hooks/useMyPsychologist';
import { savedToast, type CalendarSync } from '@/utils/calendar-sync';
import { formatDate, fromDateKey, toDateKey } from '@/utils/format';
import { toast } from '@/utils/toast';
import { professionalTitleLabel } from '@/utils/professional-title';
import {
  MAX_PACKAGE_SESSIONS,
  WEEKDAY_LETTER,
  WEEKDAY_PLURAL,
  WEEKDAY_SHORT,
  addMinutesToTime,
  expandPackageDates,
  minutesBetween,
  monthLabel,
  packageLabel,
  packageLastDate,
  shiftMonth,
  splitPackagePrice,
  weekdayOf,
} from '@/utils/packages';
import { colors, radius } from '@/theme/tokens';

const SESSION_TYPES = ['Terapia Individual', 'Retorno', 'Avaliação Inicial', 'Acompanhamento', 'Orientação Familiar', 'Outro'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

type Row = { key: string; date: string; startTime: string; endTime: string; included: boolean; extra?: boolean };
type Conflict = { index: number; reasons: string[] };

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
function parseMoney(text: string): number | null {
  const t = text.replace(/[^\d,.]/g, '');
  if (!t) return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
const dayLabel = (date: string) => {
  const [, m, d] = date.split('-');
  return `${WEEKDAY_SHORT[weekdayOf(date)]}, ${d}/${m}`;
};
function defaultMonth() {
  const now = new Date();
  const month = toDateKey(now).slice(0, 7);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return daysInMonth - now.getDate() >= 14 ? month : shiftMonth(month, 1);
}

/** "Agendar pacote": every session of a patient's month filled in once (same rules as the web). */
export default function PackageScreen() {
  const queryClient = useQueryClient();
  const { psychologist: me, isPsychologist } = useMyPsychologist();
  const psychologists = usePsychologists();
  const rooms = useRooms();
  const patients = usePatients();
  const history = useAppointments();

  const [patientName, setPatientName] = useState('');
  const [patientPicker, setPatientPicker] = useState<number | null>(null);
  const [pickedPsychologistId, setPsychologistId] = useState(0);
  const [modality, setModality] = useState<'presential' | 'online'>('presential');
  const [roomId, setRoomId] = useState(0);
  const [sessionType, setSessionType] = useState<string | null>(null);
  const [duration, setDuration] = useState('50');
  const [notes, setNotes] = useState('');
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  const [month, setMonth] = useState(defaultMonth);
  const [weekdays, setWeekdays] = useState<Record<number, string>>({});
  const [every, setEvery] = useState<'1' | '2'>('1');
  // Changes to single dates on top of the weekday pattern: unchecked, other time, removed, added
  const [excluded, setExcluded] = useState<Record<string, boolean>>({});
  const [times, setTimes] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Record<string, boolean>>({});
  const [extras, setExtras] = useState<{ key: string; date: string; startTime: string }[]>([]);
  const [priceText, setPriceText] = useState('');
  // Preview result for one set of dates (previewKey): stale results are simply not shown
  const [preview, setPreview] = useState<{ key: string; conflicts: Record<string, string[]> } | null>(null);
  const [tried, setTried] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Psychologists always book for themselves
  const psychologistId = isPsychologist ? me?.id ?? 0 : pickedPsychologistId;
  const today = toDateKey();
  const durationMin = Number(duration);
  const online = modality === 'online';

  const rows: Row[] = useMemo(() => {
    const generated = expandPackageDates({
      month,
      weekdays: Object.entries(weekdays).map(([wd, startTime]) => ({ weekday: Number(wd), startTime })),
      durationMinutes: durationMin,
      fromDate: today,
      every: every === '2' ? 2 : 1,
    }).map((g) => ({ key: `g-${g.date}-${g.startTime}`, date: g.date, startTime: g.startTime, extra: false }));
    // Extra dates may go up to 3 months past the package's month (packageLastDate)
    const lastDate = packageLastDate(month);
    const added = extras.filter((x) => x.date >= `${month}-01` && x.date <= lastDate && !generated.some((g) => g.date === x.date)).map((x) => ({ ...x, extra: true }));
    return [...generated, ...added]
      .filter((r) => !removed[r.key])
      .map((r) => {
        const startTime = times[r.key] ?? r.startTime;
        return { ...r, startTime, endTime: addMinutesToTime(startTime, durationMin), included: !excluded[r.key] };
      })
      .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  }, [month, weekdays, every, durationMin, today, extras, removed, times, excluded]);

  const included = rows.filter((r) => r.included);
  const price = parseMoney(priceText);
  const prices = price ? splitPackagePrice(price, included.length) : [];

  const choosePatient = (name: string) => {
    setPatientName(name);
    setFieldErrors((e) => ({ ...e, patientName: '' }));
    const last = [...(history.data ?? [])]
      .filter((a) => a.patientName === name && a.status !== 'canceled')
      .sort((a, b) => (b.date + b.startTime).localeCompare(a.date + a.startTime))[0];
    if (!last) return setFilledFrom(null);
    if (!isPsychologist && last.psychologistId) setPsychologistId(last.psychologistId);
    if (last.roomId === 0) {
      setModality('online');
      setRoomId(0);
    } else {
      setModality('presential');
      setRoomId(last.roomId);
    }
    const mins = String(minutesBetween(last.startTime.slice(0, 5), last.endTime.slice(0, 5)));
    if (Number(mins) >= 10 && Number(mins) <= 240) setDuration(mins);
    const lastType = (last as { sessionType?: string | null }).sessionType;
    if (lastType) setSessionType(lastType);
    if (!Object.keys(weekdays).length) setWeekdays({ [weekdayOf(last.date)]: last.startTime.slice(0, 5) });
    setFilledFrom(`${dayLabel(last.date)} às ${last.startTime.slice(0, 5)}`);
  };

  const toggleWeekday = (wd: number) =>
    setWeekdays((cur) => {
      const next = { ...cur };
      if (next[wd]) delete next[wd];
      else next[wd] = Object.values(cur)[0] ?? '09:00';
      return next;
    });
  const updateRow = (key: string, patch: { included?: boolean; startTime?: string }) => {
    if (patch.included !== undefined) setExcluded((x) => ({ ...x, [key]: !patch.included }));
    if (patch.startTime) setTimes((t) => ({ ...t, [key]: patch.startTime! }));
  };
  const removeRow = (key: string) => setRemoved((x) => ({ ...x, [key]: true }));
  const addDate = (date: string) => {
    const lastDate = packageLastDate(month);
    if (date < `${month}-01` || date > lastDate) {
      return toast.error('Fora do período do pacote', `Escolha uma data de ${formatDate(`${month}-01`)} até ${formatDate(lastDate)}.`);
    }
    if (date < today) return toast.error('Data passada', 'Escolha hoje ou uma data futura.');
    const startTime = weekdays[weekdayOf(date)] ?? Object.values(weekdays)[0] ?? '09:00';
    setExtras((xs) => [...xs, { key: `x-${date}-${Date.now()}`, date, startTime }]);
  };

  const payload = () => ({
    patientName: patientName.trim(),
    psychologistId: isPsychologist ? me?.id ?? psychologistId : psychologistId,
    roomId: online ? 0 : roomId,
    sessionType: sessionType || null,
    notes: notes.trim() || null,
    label: packageLabel(included.map((r) => r.date)) || monthLabel(month),
    totalPrice: price,
    items: included.map(({ date, startTime, endTime }) => ({ date, startTime, endTime })),
  });

  // Live preview (debounced)
  const canPreview = included.length > 0 && psychologistId > 0 && (online || roomId > 0);
  const previewKey = JSON.stringify([psychologistId, online ? 0 : roomId, included.map((r) => [r.key, r.date, r.startTime])]);
  const latest = useRef({ payload, included, patientName });
  useEffect(() => {
    latest.current = { payload, included, patientName };
  });
  useEffect(() => {
    if (!canPreview) return;
    const key = previewKey;
    const timer = setTimeout(async () => {
      const { payload: build, included: sent, patientName: name } = latest.current;
      const toMap = (list: Conflict[]) => Object.fromEntries(list.map((c) => [sent[c.index]?.key, c.reasons]));
      try {
        const body = await api<{ conflicts: Conflict[] }>('/api/appointment-packages/preview', {
          method: 'POST',
          body: { ...build(), patientName: name.trim() || 'Paciente' },
        });
        setPreview({ key, conflicts: toMap(body.conflicts) });
      } catch (e) {
        const c = e instanceof ApiError ? ((e.body as { conflicts?: Conflict[] })?.conflicts ?? []) : [];
        setPreview({ key, conflicts: toMap(c) });
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [previewKey, canPreview]);
  const conflicts = preview && preview.key === previewKey ? preview.conflicts : {};
  const checking = canPreview && preview?.key !== previewKey;

  const conflictCount = included.filter((r) => conflicts[r.key]?.length).length;

  const create = useMutation({
    mutationFn: () =>
      api<{ appointments: { date: string }[]; googleCalendar?: CalendarSync }>('/api/appointment-packages', { method: 'POST', body: payload() }),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['/api/appointments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/room-bookings'] });
      const n = saved.appointments.length;
      savedToast(`${n} ${n === 1 ? 'consulta criada' : 'consultas criadas'}`, `Pacote de ${packageLabel(included.map((r) => r.date)) || monthLabel(month)} para ${patientName.trim()}.`, saved.googleCalendar);
      router.back();
    },
    onError: (e: Error) => {
      const body = e instanceof ApiError ? (e.body as { conflicts?: Conflict[]; field?: string } | undefined) : undefined;
      if (body?.conflicts) {
        setPreview({ key: previewKey, conflicts: Object.fromEntries(body.conflicts.map((x) => [included[x.index]?.key, x.reasons])) });
        return toast.error('Há conflitos de horário', e.message);
      }
      if (body?.field && body.field !== 'items') setFieldErrors((f) => ({ ...f, [body.field!]: e.message }));
      toast.error('Não foi possível criar o pacote', e.message);
    },
  });

  const missing: string[] = [];
  if (!patientName.trim()) missing.push('o paciente');
  if (!psychologistId) missing.push('a psicóloga');
  if (!online && !roomId) missing.push('a sala');
  if (!Object.keys(weekdays).length && !rows.length) missing.push('os dias da semana');
  const blocked = missing.length
    ? `Falta escolher ${missing.join(', ').replace(/, ([^,]*)$/, ' e $1')}.`
    : !included.length
      ? 'Marque pelo menos uma data.'
      : included.length > MAX_PACKAGE_SESSIONS
        ? `No máximo ${MAX_PACKAGE_SESSIONS} sessões por pacote.`
        : conflictCount
          ? `Resolva ${conflictCount === 1 ? 'o conflito marcado' : `os ${conflictCount} conflitos marcados`} em vermelho.`
          : checking
            ? 'Conferindo a agenda…'
            : null;

  const submit = () => {
    setTried(true);
    if (blocked) return toast.error('Falta pouco', blocked);
    create.mutate();
  };

  const pattern = WEEK_ORDER.filter((wd) => weekdays[wd]).map((wd) => `${WEEKDAY_PLURAL[wd]} às ${weekdays[wd]}`).join(' e ');
  const summary = [
    `${included.length} ${included.length === 1 ? 'sessão' : 'sessões'}`,
    pattern ? `${every === '2' ? 'a cada 15 dias, ' : ''}${pattern}` : null,
    packageLabel(included.map((r) => r.date)) || monthLabel(month),
    price ? brl(price) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const patientOptions = useMemo(
    () => (patients.data ?? []).map((p) => ({ label: p.fullName, value: p.id, description: p.email ?? undefined })),
    [patients.data],
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Agendar pacote' }} />
      <Screen
        footer={
          <View style={{ gap: 8 }}>
            {included.length > 0 && (
              <AppText variant="caption" tone="muted" center>
                {summary}
              </AppText>
            )}
            {tried && blocked && (
              <AppText variant="caption" tone="danger" center>
                {blocked}
              </AppText>
            )}
            <Button
              title={included.length ? `Criar ${included.length} ${included.length === 1 ? 'consulta' : 'consultas'}` : 'Criar consultas'}
              onPress={submit}
              loading={create.isPending}
            />
          </View>
        }>
        {/* 1. Paciente e local */}
        <Card style={styles.section}>
          <AppText variant="overline" tone="subtle">1 · Paciente e local</AppText>
          <TextField
            label="Paciente"
            placeholder="Nome do paciente"
            icon={User}
            autoCapitalize="words"
            value={patientName}
            onChangeText={(v) => {
              setPatientName(v);
              setFieldErrors((e) => ({ ...e, patientName: '' }));
            }}
            onBlur={() => patientName.trim() && choosePatient(patientName.trim())}
            error={fieldErrors.patientName || (tried && !patientName.trim() ? 'Informe o paciente' : undefined)}
          />
          {patientOptions.length > 0 && (
            <SelectField
              placeholder="Buscar paciente cadastrado"
              value={patientPicker}
              options={patientOptions}
              searchable
              onChange={(id) => {
                setPatientPicker(id);
                const p = patients.data?.find((x) => x.id === id);
                if (p) choosePatient(p.fullName);
              }}
            />
          )}
          {filledFrom && (
            <View style={styles.hint}>
              <Sparkles size={14} color={colors.success} />
              <AppText variant="caption" tone="success" style={{ flex: 1 }}>
                Preenchido com base na última consulta ({filledFrom}). Ajuste se precisar.
              </AppText>
            </View>
          )}

          {isPsychologist ? (
            <View style={{ gap: 6 }}>
              <AppText variant="label">{professionalTitleLabel(me?.professionalTitle)}</AppText>
              <View style={styles.readonly}>
                <AppText>{me?.user?.fullName ?? '—'}</AppText>
              </View>
            </View>
          ) : (
            <SelectField
              label="Psicóloga"
              value={psychologistId || null}
              options={(psychologists.data ?? []).map((p) => ({ label: p.user?.fullName ?? `#${p.id}`, value: p.id }))}
              onChange={(v) => setPsychologistId(v)}
              error={fieldErrors.psychologistId || (tried && !psychologistId ? 'Selecione a psicóloga' : undefined)}
            />
          )}

          <AppText variant="label">Modalidade</AppText>
          <Segmented
            segments={[
              { label: 'Presencial', value: 'presential' },
              { label: 'Online', value: 'online' },
            ]}
            value={modality}
            onChange={(v) => {
              setModality(v);
              if (v === 'online') setRoomId(0);
            }}
          />
          {!online && (
            <SelectField
              label="Sala"
              value={roomId || null}
              options={(rooms.data ?? []).map((r) => ({ label: r.name, value: r.id }))}
              onChange={(v) => setRoomId(v)}
              error={fieldErrors.roomId || (tried && !roomId ? 'Selecione a sala' : undefined)}
            />
          )}
          <SelectField
            label="Tipo de sessão (opcional)"
            value={sessionType}
            options={SESSION_TYPES.map((t) => ({ label: t, value: t }))}
            onChange={setSessionType}
          />
        </Card>

        {/* 2. Dias e horários */}
        <Card style={styles.section}>
          <View style={styles.monthRow}>
            <AppText variant="overline" tone="subtle" style={{ flex: 1 }}>2 · Dias e horários</AppText>
            <Pressable
              onPress={() => setMonth((m) => shiftMonth(m, -1))}
              disabled={month <= today.slice(0, 7)}
              accessibilityRole="button"
              accessibilityLabel="Mês anterior"
              hitSlop={8}
              style={[styles.monthBtn, month <= today.slice(0, 7) && { opacity: 0.35 }]}>
              <ChevronLeft size={18} color={colors.text} />
            </Pressable>
            <AppText weight="semibold" accessibilityLiveRegion="polite">{monthLabel(month).replace('/', ' ')}</AppText>
            <Pressable onPress={() => setMonth((m) => shiftMonth(m, 1))} accessibilityRole="button" accessibilityLabel="Próximo mês" hitSlop={8} style={styles.monthBtn}>
              <ChevronRight size={18} color={colors.text} />
            </Pressable>
          </View>

          <AppText variant="label">Em quais dias da semana?</AppText>
          <View style={styles.chips}>
            {WEEK_ORDER.map((wd) => {
              const active = !!weekdays[wd];
              return (
                <Pressable
                  key={wd}
                  onPress={() => toggleWeekday(wd)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: active }}
                  accessibilityLabel={WEEKDAY_PLURAL[wd]}
                  style={[styles.chip, active && styles.chipActive, tried && !Object.keys(weekdays).length && !rows.length && { borderColor: colors.danger }]}>
                  <AppText weight="semibold" tone={active ? 'inverse' : 'default'}>{WEEKDAY_LETTER[wd]}</AppText>
                </Pressable>
              );
            })}
          </View>

          {WEEK_ORDER.filter((wd) => weekdays[wd]).map((wd) => (
            <DateTimeField
              key={wd}
              label={`Horário ${WEEKDAY_PLURAL[wd].replace(/s$/, '')}`}
              mode="time"
              value={weekdays[wd]}
              onChange={(v) => setWeekdays((cur) => ({ ...cur, [wd]: v }))}
            />
          ))}

          <DurationPicker value={durationMin} onChange={(m) => setDuration(String(m))} />
          <AppText variant="label">Frequência</AppText>
          <Segmented
            segments={[
              { label: 'Semanal', value: '1' },
              { label: 'Quinzenal', value: '2' },
            ]}
            value={every}
            onChange={setEvery}
          />
        </Card>

        {/* 3. Sessões e valor */}
        <Card style={styles.section}>
          <AppText variant="overline" tone="subtle">3 · Confira as sessões{checking ? ' (conferindo…)' : ''}</AppText>
          {rows.length === 0 ? (
            <AppText tone="muted">Escolha os dias da semana e as sessões de {monthLabel(month).replace('/', ' de ')} aparecem aqui.</AppText>
          ) : (
            rows.map((r, i) => {
              const reasons = r.included ? conflicts[r.key] : undefined;
              const idx = included.findIndex((x) => x.key === r.key);
              const rowPrice = idx !== -1 && prices.length ? prices[idx] : null;
              return (
                <View key={r.key} style={[styles.sessionRow, i > 0 && styles.sessionDivider, reasons && styles.sessionConflict]}>
                  <View style={styles.sessionTop}>
                    <Pressable
                      onPress={() => updateRow(r.key, { included: !r.included })}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: r.included }}
                      accessibilityLabel={`Incluir ${dayLabel(r.date)} às ${r.startTime}`}
                      hitSlop={6}
                      style={[styles.check, r.included && styles.checkOn]}>
                      {r.included && <Check size={14} color={colors.onPrimary} />}
                    </Pressable>
                    <AppText weight="semibold" style={[{ flex: 1 }, !r.included && { textDecorationLine: 'line-through', color: colors.textMuted }]}>
                      {dayLabel(r.date)}
                      {r.extra ? '  · extra' : ''}
                    </AppText>
                    {rowPrice != null && <AppText variant="caption" tone="success">{brl(rowPrice)}</AppText>}
                    <Pressable onPress={() => removeRow(r.key)} accessibilityRole="button" accessibilityLabel={`Remover ${dayLabel(r.date)}`} hitSlop={8}>
                      <X size={18} color={colors.textMuted} />
                    </Pressable>
                  </View>
                  {r.included && (
                    <View style={styles.sessionTime}>
                      <DateTimeField mode="time" value={r.startTime} onChange={(v) => updateRow(r.key, { startTime: v })} error={reasons ? ' ' : undefined} />
                      <AppText tone="muted">até {r.endTime}</AppText>
                    </View>
                  )}
                  {reasons && (
                    <View style={styles.hint}>
                      <AlertTriangle size={14} color={colors.danger} />
                      <AppText variant="caption" tone="danger" style={{ flex: 1 }}>
                        {reasons.join(' · ')}. Troque o horário ou desmarque.
                      </AppText>
                    </View>
                  )}
                </View>
              );
            })
          )}
          <DateTimeField
            mode="date"
            value=""
            placeholder="Adicionar outra data"
            onChange={addDate}
            minimumDate={new Date()}
            maximumDate={fromDateKey(packageLastDate(month))}
          />
          {!canPreview && included.length > 0 && (
            <AppText variant="caption" tone="muted">Escolha a psicóloga e a sala para conferir se os horários estão livres.</AppText>
          )}
        </Card>

        <Card style={styles.section}>
          <TextField
            label="Valor do pacote (opcional)"
            placeholder="R$ 0,00"
            keyboardType="decimal-pad"
            value={priceText}
            onChangeText={setPriceText}
            hint={
              price && included.length
                ? prices.every((p) => p === prices[0])
                  ? `${included.length} ${included.length === 1 ? 'sessão' : 'sessões'} × ${brl(prices[0])}`
                  : `${included.length} sessões de ${brl(prices[0])} (a última fica com ${brl(prices[prices.length - 1])})`
                : 'O valor é dividido igualmente e fica marcado em cada sessão.'
            }
          />
          <TextField label="Observações (opcional)" multiline value={notes} onChangeText={setNotes} placeholder="Vale para todas as sessões" />
        </Card>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  readonly: { minHeight: 50, borderRadius: 12, backgroundColor: colors.surfaceMuted, paddingHorizontal: 14, justifyContent: 'center' },
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  monthRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  monthBtn: { width: 36, height: 36, borderRadius: radius.md, borderWidth: 1, borderColor: colors.divider, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.divider, alignItems: 'center', justifyContent: 'center' },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  sessionRow: { gap: 8, paddingVertical: 10, paddingHorizontal: 4, borderRadius: radius.md },
  sessionDivider: { borderTopWidth: 1, borderTopColor: colors.divider },
  sessionConflict: { backgroundColor: colors.dangerSoft, paddingHorizontal: 8 },
  sessionTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sessionTime: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 32 },
  check: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: colors.divider, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
});
