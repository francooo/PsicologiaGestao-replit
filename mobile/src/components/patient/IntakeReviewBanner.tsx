import { StyleSheet } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { api } from '@/api/client';
import { formatDate } from '@/utils/format';
import { toast } from '@/utils/toast';
import { colors } from '@/theme/tokens';

type IntakeInfo = { source: string; reviewedAt: string | null; privacyAcceptedAt: string | null; homonym: boolean };

/** Patient who registered through the link: "confira os dados" until marked as checked, plus the homonym warning (same API as the web). */
export function IntakeReviewBanner({ patientId, source, createdAt }: { patientId: number; source: unknown; createdAt?: string | null }) {
  const queryClient = useQueryClient();
  const fromLink = source === 'intake_link';
  const key = ['/api/patient-intake/patients', patientId] as const;
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api<IntakeInfo>(`/api/patient-intake/patients/${patientId}`),
    enabled: fromLink,
    retry: false,
  });
  const review = useMutation({
    mutationFn: () => api(`/api/patient-intake/patients/${patientId}/reviewed`, { method: 'POST', body: {} }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: ['/api/patients'] });
      toast.success('Cadastro conferido');
    },
    onError: (e: Error) => toast.error('Erro', e.message),
  });

  if (!fromLink || !data) return null;
  const reviewed = !!data.reviewedAt;
  return (
    <>
      {!reviewed && (
        <Card style={[styles.card, { borderColor: colors.primary }]}>
          <AppText weight="semibold">Cadastrado pelo próprio paciente</AppText>
          <AppText variant="caption" tone="muted">
            Cadastro feito pelo link{createdAt ? ` em ${formatDate(createdAt, 'dd/MM/yyyy')}` : ''}. Confira os dados na aba Dados.
          </AppText>
          <Button
            title="Marcar como conferido"
            size="sm"
            loading={review.isPending}
            icon={<CheckCircle2 size={16} color={colors.onPrimary} />}
            onPress={() => review.mutate()}
          />
        </Card>
      )}
      {data.homonym && (
        <Card style={[styles.card, { borderColor: colors.warning }]}>
          <AppText weight="semibold">Já existe outro paciente com este nome</AppText>
          <AppText variant="caption" tone="muted">
            Os lembretes por WhatsApp podem não ser enviados até os nomes ficarem diferentes (por exemplo, com o sobrenome completo).
          </AppText>
        </Card>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, borderWidth: 1 },
});
