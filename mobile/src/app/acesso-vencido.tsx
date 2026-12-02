import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowLeftRight, CalendarX2, CreditCard, LogOut, Mail, RefreshCw } from 'lucide-react-native';
import * as WebBrowser from 'expo-web-browser';
import { api } from '@/api/client';
import { SubscriptionCard } from '@/components/profile/SubscriptionCard';

import { AuthShell } from '@/components/brand/AuthShell';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/auth/AuthProvider';
import { SUPPORT_EMAIL, formatDay } from '@/utils/company-access';
import { toast } from '@/utils/toast';
import { colors, radius } from '@/theme/tokens';

/** Shown instead of the app while the active clinic's access is expired (the platform admin is never blocked). */
export default function AccessExpiredScreen() {
  const { user, signOut, refreshUser } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [paying, setPaying] = useState(false);
  const [checking, setChecking] = useState(false);
  const company = user?.activeCompany;
  if (!user || !company) return null;
  const others = user.companies.filter((c) => c.id !== company.id && !c.accessExpired);

  const contactSupport = async () => {
    const subject = encodeURIComponent(`Renovação do acesso – ${company.name}`);
    try {
      await Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${subject}`);
    } catch {
      toast.info('Nenhum app de e-mail encontrado', `Escreva para ${SUPPORT_EMAIL}`);
    }
  };

  // Self-service clinic: the admin pays the open invoice from here; the rest of the team asks the admin
  const selfService = company.billingProvider === 'asaas';
  const canPay = selfService && user.role === 'admin';

  const pay = async () => {
    setPaying(true);
    try {
      const billing = await api<{ openInvoice: { invoiceUrl: string } | null; billingStatus: string | null }>('/api/billing');
      if (billing.openInvoice) await WebBrowser.openBrowserAsync(billing.openInvoice.invoiceUrl);
      else
        toast.info(
          billing.billingStatus === 'canceled' ? 'Assinatura cancelada' : 'Nenhuma fatura em aberto',
          billing.billingStatus === 'canceled' ? 'Reative em Configurações → Assinatura, no site.' : 'Se você já pagou, toque em "Já paguei".',
        );
    } catch (e) {
      toast.error('Não foi possível abrir a fatura', (e as Error).message);
    } finally {
      setPaying(false);
    }
  };

  const checkAgain = async () => {
    setChecking(true);
    await refreshUser().catch(() => {});
    setChecking(false);
  };

  const leave = async () => {
    setLeaving(true);
    await signOut();
  };

  return (
    <AuthShell title="Acesso da clínica vencido">
      <View style={styles.icon}>
        <CalendarX2 size={30} color={colors.danger} />
      </View>
      <AppText tone="muted" center>
        O acesso de{' '}
        <AppText weight="semibold" style={{ color: colors.ink }}>
          {company.name}
        </AppText>{' '}
        ao ConsultaPsi
        {company.accessValidUntil ? ` foi até ${formatDay(company.accessValidUntil)}` : ' venceu'}. Os dados continuam guardados
        e voltam a ficar disponíveis assim que o acesso for renovado.
      </AppText>
      {/* Clinic billed by hand: its admin can switch to the automatic payment right here */}
      {!selfService && user.role === 'admin' && (
        <View style={{ marginTop: 16 }}>
          <SubscriptionCard />
        </View>
      )}
      {selfService && !canPay && (
        <AppText tone="muted" center style={{ marginTop: 8 }}>
          Peça ao administrador da clínica para regularizar a mensalidade.
        </AppText>
      )}

      <View style={styles.actions}>
        {canPay && <Button title="Pagar mensalidade" icon={<CreditCard size={18} color={colors.onPrimary} />} loading={paying} onPress={pay} />}
        {canPay && (
          <Button title="Já paguei" variant="outline" icon={<RefreshCw size={18} color={colors.ink} />} loading={checking} onPress={checkAgain} />
        )}
        <Button
          title="Falar com o suporte"
          variant={canPay ? 'ghost' : 'primary'}
          icon={<Mail size={18} color={canPay ? colors.primary : colors.onPrimary} />}
          onPress={contactSupport}
        />
        {others.length > 0 && (
          <Button
            title="Trocar clínica"
            variant="outline"
            icon={<ArrowLeftRight size={18} color={colors.ink} />}
            onPress={() => router.push('/selecionar-empresa')}
          />
        )}
        <Button title="Sair" variant="ghost" icon={<LogOut size={18} color={colors.primary} />} loading={leaving} onPress={leave} />
      </View>
      <AppText variant="caption" tone="subtle" center style={{ marginTop: 16 }}>
        {SUPPORT_EMAIL}
      </AppText>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  icon: {
    width: 64,
    height: 64,
    borderRadius: radius.pill,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.dangerSoft,
    marginBottom: 16,
  },
  actions: { gap: 10, marginTop: 24 },
});
