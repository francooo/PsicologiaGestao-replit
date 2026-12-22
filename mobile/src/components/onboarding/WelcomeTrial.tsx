import { useState } from 'react';
import { Linking, StyleSheet, Switch, View } from 'react-native';
import { router } from 'expo-router';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { useAuth } from '@/auth/AuthProvider';
import { api } from '@/api/client';
import { WEB_URL } from '@/config';
import { colors } from '@/theme/tokens';

const defaultName = (fullName: string) => {
  const first = fullName.trim().split(/\s+/)[0];
  return first ? `Consultório de ${first}` : '';
};

/** First access of an own account: one tap creates the clinic on a 7-day free trial. */
export function WelcomeTrial() {
  const { user, refreshUser, signOut } = useAuth();
  const [clinicName, setClinicName] = useState(defaultName(user?.fullName ?? ''));
  const [attends, setAttends] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const start = async () => {
    setError(null);
    if (clinicName.trim().length < 2) return setError('Informe o nome da clínica ou consultório.');
    if (!acceptTerms) return setError('Aceite os Termos de Uso e a Política de Privacidade para continuar.');
    setSaving(true);
    try {
      await api('/api/onboarding/start', { method: 'POST', body: { clinicName: clinicName.trim(), attends, acceptTerms } });
      const me = await refreshUser();
      if (me.activeCompany) router.replace('/');
    } catch (e: any) {
      setError(e?.message || 'Não foi possível criar a clínica agora. Tente de novo.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <AppText tone="muted">
        Sua clínica fica pronta em um toque, com 7 dias grátis e todos os recursos liberados. Sem cartão agora: você escolhe o plano até o fim
        do teste.
      </AppText>
      <TextField
        label="Nome da clínica ou consultório"
        value={clinicName}
        onChangeText={setClinicName}
        maxLength={120}
        hint="Aparece para os pacientes. Você pode mudar depois."
      />
      <View style={styles.row}>
        <AppText style={styles.rowText}>Eu também atendo pacientes (cria a sua agenda de profissional)</AppText>
        <Switch
          value={attends}
          onValueChange={setAttends}
          trackColor={{ true: colors.primary, false: colors.border }}
          accessibilityLabel="Eu também atendo pacientes"
        />
      </View>
      <View style={styles.row}>
        <AppText style={styles.rowText}>
          Li e aceito os{' '}
          <AppText style={styles.link} onPress={() => Linking.openURL(`${WEB_URL}/termos`)}>
            Termos de Uso
          </AppText>{' '}
          e a{' '}
          <AppText style={styles.link} onPress={() => Linking.openURL(`${WEB_URL}/privacidade`)}>
            Política de Privacidade
          </AppText>
          .
        </AppText>
        <Switch
          value={acceptTerms}
          onValueChange={setAcceptTerms}
          trackColor={{ true: colors.primary, false: colors.border }}
          accessibilityLabel="Aceito os Termos de Uso e a Política de Privacidade"
        />
      </View>
      {error && (
        <AppText tone="danger" accessibilityRole="alert">
          {error}
        </AppText>
      )}
      <Button title="Começar meu teste grátis de 7 dias" loading={saving} onPress={start} />
      <Button title="Sair" variant="ghost" onPress={signOut} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1 },
  link: { color: colors.primary, textDecorationLine: 'underline' },
});
