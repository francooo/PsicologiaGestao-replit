import { StyleSheet, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CreditCard, ExternalLink } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LoadingState } from '@/components/ui/States';
import { api } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { confirm } from '@/utils/confirm';
import { formatDay } from '@/utils/company-access';
import { toast } from '@/utils/toast';
import { colors, radius } from '@/theme/tokens';

type Invoice = { id: string; value: number; dueDate: string; status: string; invoiceUrl: string };
type PlanOption = { key: string; name: string; price: number; maxProfessionals: number | null; highlights: string[] };
type Billing = {
  selfService: boolean;
  plan: string | null;
  monthlyPrice: number | null;
  billingStatus: 'trialing' | 'active' | 'overdue' | 'canceled' | null;
  accessValidUntil: string | null;
  accessExpired: boolean;
  paymentPending: boolean;
  graceDays: number;
  subscriptionReady: boolean;
  professionals: number;
  openInvoice: Invoice | null;
  invoicesError: string | null;
  plans: PlanOption[];
};

const KEY = ['/api/billing'];
const PAYMENTS_KEY = ['/api/billing/payments'];

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const plusDays = (iso: string, days: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

function situation(b: Billing): { label: string; tone: BadgeTone } {
  if (b.accessExpired) return { label: 'Bloqueada', tone: 'danger' };
  if (b.billingStatus === 'canceled') return { label: 'Cancelada', tone: 'neutral' };
  if (b.paymentPending || b.billingStatus === 'overdue') return { label: 'Pagamento pendente', tone: 'warning' };
  if (b.billingStatus === 'trialing') return { label: 'Teste grátis', tone: 'primary' };
  return { label: 'Ativa', tone: 'success' };
}

function invoiceStatus(s: string): { label: string; tone: BadgeTone } {
  if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(s)) return { label: 'Paga', tone: 'success' };
  if (s === 'PENDING') return { label: 'Em aberto', tone: 'primary' };
  if (s === 'OVERDUE') return { label: 'Vencida', tone: 'warning' };
  if (s.startsWith('REFUND')) return { label: 'Estornada', tone: 'neutral' };
  return { label: s, tone: 'neutral' };
}

const openInvoice = (url: string) => WebBrowser.openBrowserAsync(url).catch(() => toast.error('Não foi possível abrir a fatura'));

/** Configurações → Assinatura (clinic admin). Same API as the web section; the invoice opens in the browser. */
export function SubscriptionCard() {
  const billing = useQuery({ queryKey: KEY, queryFn: () => api<Billing>('/api/billing') });
  if (billing.isLoading) return <LoadingState />;
  if (billing.error || !billing.data) {
    return (
      <Card>
        <AppText tone="danger">{(billing.error as Error)?.message ?? 'Não foi possível carregar a assinatura.'}</AppText>
      </Card>
    );
  }
  const b = billing.data;
  if (!b.selfService) {
    return (
      <Card style={{ gap: 8 }}>
        <AppText variant="subtitle">Assinatura</AppText>
        <AppText tone="muted">
          {b.accessValidUntil ? `Acesso até ${formatDay(b.accessValidUntil)}. ` : ''}A assinatura desta clínica é gerenciada pelo suporte.
        </AppText>
      </Card>
    );
  }
  return <SelfService billing={b} />;
}

function SelfService({ billing: b }: { billing: Billing }) {
  const queryClient = useQueryClient();
  const { refreshUser } = useAuth();
  const canceled = b.billingStatus === 'canceled';
  const current = b.plans.find((p) => p.key === b.plan);
  const status = situation(b);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: KEY });
    queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY });
    refreshUser().catch(() => {});
  };

  const changePlan = useMutation({
    mutationFn: (plan: string) => api(canceled ? '/api/billing/reactivate' : '/api/billing/plan', { method: 'POST', body: { plan } }),
    onSuccess: () => {
      refresh();
      toast.success(canceled ? 'Assinatura reativada' : 'Plano alterado');
    },
    onError: (e: Error) => toast.error('Não foi possível concluir', e.message),
  });

  const cancel = useMutation({
    mutationFn: () => api('/api/billing/cancel', { method: 'POST' }),
    onSuccess: () => {
      refresh();
      toast.success('Assinatura cancelada');
    },
    onError: (e: Error) => toast.error('Não foi possível cancelar', e.message),
  });

  const pickPlan = async (p: PlanOption) => {
    const ok = await confirm({
      title: canceled ? `Reativar no plano ${p.name}?` : `Mudar para o plano ${p.name}?`,
      message: canceled
        ? `${brl(p.price)}/mês. A próxima mensalidade chega por e-mail.`
        : `Os recursos mudam agora e o valor de ${brl(p.price)}/mês vale a partir da próxima mensalidade.`,
    });
    if (ok) changePlan.mutate(p.key);
  };

  const askCancel = async () => {
    const ok = await confirm({
      title: 'Cancelar a assinatura?',
      message: `Não haverá novas cobranças. ${b.accessValidUntil ? `A clínica funciona até ${formatDay(b.accessValidUntil)}. ` : ''}Os dados ficam guardados e você pode reativar quando quiser.`,
      confirmLabel: 'Cancelar assinatura',
      destructive: true,
    });
    if (ok) cancel.mutate();
  };

  const until = b.accessValidUntil;
  const summary = !until
    ? null
    : canceled
      ? `Sem novas cobranças. Acesso até ${formatDay(until)}.`
      : b.accessExpired
        ? `Acesso bloqueado: a mensalidade venceu em ${formatDay(until)}. Pague a fatura para liberar.`
        : b.paymentPending
          ? `A mensalidade venceu em ${formatDay(until)}. Pague até ${formatDay(plusDays(until, b.graceDays))} para não bloquear.`
          : b.billingStatus === 'trialing'
            ? `Teste grátis até ${formatDay(until)}, quando vence a primeira mensalidade.`
            : `Pago até ${formatDay(until)}.`;

  return (
    <View style={{ gap: 12 }}>
      <Card style={{ gap: 10 }}>
        <View style={styles.row}>
          <CreditCard size={18} color={colors.textMuted} />
          <AppText variant="subtitle" style={{ flex: 1 }}>
            Plano {current?.name ?? '—'}
            {b.monthlyPrice != null ? ` · ${brl(b.monthlyPrice)}/mês` : ''}
          </AppText>
          <Badge label={status.label} tone={status.tone} />
        </View>
        {summary && <AppText tone="muted">{summary}</AppText>}
        {b.openInvoice && (
          <View style={styles.invoiceBox}>
            <AppText weight="semibold">
              Mensalidade de {brl(b.openInvoice.value)} · vence em {formatDay(b.openInvoice.dueDate)}
            </AppText>
            <AppText variant="caption" tone="muted">
              Pix, boleto ou cartão. O acesso renova assim que o pagamento é confirmado.
            </AppText>
            <Button title="Pagar agora" icon={<ExternalLink size={16} color={colors.onPrimary} />} onPress={() => openInvoice(b.openInvoice!.invoiceUrl)} />
          </View>
        )}
        {!b.subscriptionReady && !canceled && (
          <AppText variant="caption" tone="muted">
            Estamos preparando a cobrança. A primeira fatura aparece aqui e chega por e-mail.
          </AppText>
        )}
        {b.invoicesError && (
          <AppText variant="caption" tone="danger">
            {b.invoicesError}
          </AppText>
        )}
      </Card>

      <AppText variant="label" tone="muted">
        {canceled ? 'Reativar a assinatura' : 'Mudar de plano'}
      </AppText>
      {b.plans.map((p) => {
        const isCurrent = p.key === b.plan && !canceled;
        const overLimit = p.maxProfessionals !== null && b.professionals > p.maxProfessionals;
        return (
          <Card key={p.key} style={isCurrent ? { gap: 8, borderColor: colors.primary, borderWidth: 1.5 } : { gap: 8 }}>
            <View style={styles.row}>
              <AppText weight="semibold" style={{ flex: 1 }}>
                {p.name} · {brl(p.price)}/mês
              </AppText>
              {isCurrent && <Badge label="Atual" tone="primary" />}
            </View>
            <AppText variant="caption" tone="muted">
              {p.maxProfessionals === null ? 'Profissionais ilimitados' : p.maxProfessionals === 1 ? '1 profissional' : `Até ${p.maxProfessionals} profissionais`}
            </AppText>
            {p.highlights.slice(0, 3).map((h) => (
              <View key={h} style={styles.row}>
                <Check size={14} color={colors.success} />
                <AppText variant="caption" tone="muted" style={{ flex: 1 }}>
                  {h}
                </AppText>
              </View>
            ))}
            {!isCurrent && (
              <Button
                title={overLimit ? `A clínica tem ${b.professionals} profissionais` : canceled ? `Reativar no ${p.name}` : `Mudar para ${p.name}`}
                size="sm"
                variant="outline"
                disabled={overLimit || changePlan.isPending}
                loading={changePlan.isPending && changePlan.variables === p.key}
                onPress={() => pickPlan(p)}
              />
            )}
          </Card>
        );
      })}

      <Invoices />

      {!canceled && <Button title="Cancelar assinatura" variant="ghost" loading={cancel.isPending} onPress={askCancel} />}
    </View>
  );
}

function Invoices() {
  const invoices = useQuery({ queryKey: PAYMENTS_KEY, queryFn: () => api<Invoice[]>('/api/billing/payments') });
  return (
    <Card style={{ gap: 10 }}>
      <AppText variant="subtitle">Faturas</AppText>
      {invoices.isLoading ? (
        <LoadingState />
      ) : invoices.error ? (
        <AppText tone="danger">{(invoices.error as Error).message}</AppText>
      ) : !invoices.data?.length ? (
        <AppText tone="muted">Nenhuma fatura ainda.</AppText>
      ) : (
        invoices.data.slice(0, 12).map((inv) => {
          const s = invoiceStatus(inv.status);
          const open = inv.status === 'PENDING' || inv.status === 'OVERDUE';
          return (
            <View key={inv.id} style={styles.invoiceRow}>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText weight="semibold">{brl(inv.value)}</AppText>
                <AppText variant="caption" tone="muted">
                  Vencimento {formatDay(inv.dueDate)}
                </AppText>
              </View>
              <Badge label={s.label} tone={s.tone} />
              <Button title={open ? 'Pagar' : 'Ver'} size="sm" variant={open ? 'primary' : 'ghost'} onPress={() => openInvoice(inv.invoiceUrl)} />
            </View>
          );
        })
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  invoiceBox: {
    gap: 8,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surfaceMuted,
  },
  invoiceRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
