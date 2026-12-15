import { useState } from 'react';
import { Alert, Share, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Copy, Link2, RefreshCw, Share2, ShieldOff } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { api } from '@/api/client';
import { formatDate } from '@/utils/format';
import { toast } from '@/utils/toast';
import { colors, radius } from '@/theme/tokens';

type LinkInfo = {
  url: string | null;
  createdAt: string;
  usesCount: number;
  lastUsedAt: string | null;
  duplicateCount: number;
  lastDuplicateAt: string | null;
};
type LinkState = { psychologistId: number; link: LinkInfo | null; message: string | null };

const KEY = ['/api/patient-intake/link'] as const;

/** "Link de cadastro": the psychologist's own reusable link for patients to register themselves (same API as the web). */
export default function IntakeLinkScreen() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => api<LinkState>('/api/patient-intake/link'), retry: false });
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: () => api<LinkState>('/api/patient-intake/link', { method: 'POST', body: {} }),
    onSuccess: (d) => {
      queryClient.setQueryData(KEY, d);
      toast.success('Link pronto', 'Envie ao paciente.');
    },
    onError: (e: Error) => toast.error('Não foi possível gerar o link', e.message),
  });
  const revoke = useMutation({
    mutationFn: () => api('/api/patient-intake/link/revoke', { method: 'POST', body: {} }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEY });
      toast.success('Link desativado');
    },
    onError: (e: Error) => toast.error('Erro', e.message),
  });

  const data = query.data;
  const link = data?.link ?? null;
  const busy = create.isPending || revoke.isPending;

  const confirmNew = () =>
    Alert.alert('Gerar um novo link?', 'O link atual deixa de funcionar. Quem ainda não preencheu precisará receber o novo.', [
      { text: 'Voltar', style: 'cancel' },
      { text: 'Gerar novo', onPress: () => create.mutate() },
    ]);
  const confirmRevoke = () =>
    Alert.alert('Desativar o link?', 'Quem abrir o link verá que ele não é mais válido.', [
      { text: 'Voltar', style: 'cancel' },
      { text: 'Desativar', style: 'destructive', onPress: () => revoke.mutate() },
    ]);

  return (
    <>
      <Stack.Screen options={{ title: 'Link de cadastro' }} />
      <Screen refreshing={query.isRefetching} onRefresh={query.refetch}>
        <AppText tone="muted">
          O paciente preenche os próprios dados e entra direto na sua lista, marcado para você conferir. O mesmo link serve para
          vários pacientes.
        </AppText>

        {query.isLoading ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState message={(query.error as Error).message} onRetry={query.refetch} />
        ) : !link ? (
          <Button
            title="Gerar link"
            loading={create.isPending}
            icon={<Link2 size={18} color={colors.onPrimary} />}
            onPress={() => create.mutate()}
          />
        ) : (
          <>
            {link.url ? (
              <Card style={{ gap: 12 }}>
                <View style={styles.url}>
                  <AppText selectable>{link.url}</AppText>
                </View>
                <Button
                  title="Compartilhar"
                  icon={<Share2 size={18} color={colors.onPrimary} />}
                  onPress={() => Share.share({ message: data?.message ?? link.url! })}
                />
                <Button
                  title={copied ? 'Copiado' : 'Copiar link'}
                  variant="outline"
                  icon={<Copy size={18} color={colors.ink} />}
                  onPress={async () => {
                    await Clipboard.setStringAsync(link.url!);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                />
              </Card>
            ) : (
              <Card>
                <AppText tone="muted">Este link não pode ser exibido de novo. Gere um novo para compartilhar.</AppText>
              </Card>
            )}

            <View style={styles.stats}>
              <Card style={styles.stat}>
                <AppText variant="heading">{link.usesCount}</AppText>
                <AppText variant="caption" tone="muted">
                  cadastro(s) recebido(s){link.lastUsedAt ? `, o último em ${formatDate(link.lastUsedAt, 'dd/MM/yyyy')}` : ''}
                </AppText>
              </Card>
              <Card style={styles.stat}>
                <AppText variant="heading">{link.duplicateCount}</AppText>
                <AppText variant="caption" tone="muted">
                  tentativa(s) com CPF já cadastrado
                  {link.lastDuplicateAt ? `, a última em ${formatDate(link.lastDuplicateAt, 'dd/MM/yyyy')}` : ''}
                </AppText>
              </Card>
            </View>
            <AppText variant="caption" tone="muted">
              Criado em {formatDate(link.createdAt, 'dd/MM/yyyy')}. Quem já é paciente e preenche de novo não gera cadastro duplicado.
            </AppText>

            <Button
              title="Gerar novo link"
              variant="outline"
              disabled={busy}
              icon={<RefreshCw size={18} color={colors.ink} />}
              onPress={confirmNew}
            />
            <Button
              title="Desativar"
              variant="ghost"
              disabled={busy}
              loading={revoke.isPending}
              icon={<ShieldOff size={18} color={colors.primary} />}
              onPress={confirmRevoke}
            />
          </>
        )}
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  url: { backgroundColor: colors.background, borderRadius: radius.md, padding: 12 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, gap: 4 },
});
