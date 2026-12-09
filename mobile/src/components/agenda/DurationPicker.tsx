import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Sheet } from '@/components/ui/Sheet';
import { TextField } from '@/components/ui/TextField';
import { api } from '@/api/client';
import { useDurations } from '@/api/queries';
import { useAuth } from '@/auth/AuthProvider';
import { confirm } from '@/utils/confirm';
import { mergeDurations, validDuration } from '@/utils/packages';
import { toast } from '@/utils/toast';
import { colors, radius } from '@/theme/tokens';

type Durations = { durations: number[]; custom: number[] };
const KEY = ['/api/appointment-durations'];

/**
 * Session length as chips (same as the web): the clinic's lengths, the one in use and "+ Outra",
 * which saves a new length for the whole clinic. Admin/reception remove an extra with a long press.
 */
export function DurationPicker({ value, onChange, label = 'Duração' }: { value: number; onChange: (minutes: number) => void; label?: string }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { durations, custom } = useDurations();
  const canRemove = user?.role === 'admin' || user?.role === 'receptionist';
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const list = mergeDurations(durations, value > 0 ? [value] : []);

  const add = useMutation({
    mutationFn: (minutes: number) => api<Durations>('/api/appointment-durations', { method: 'POST', body: { minutes } }),
    onSuccess: (data, minutes) => {
      queryClient.setQueryData(KEY, data);
      onChange(minutes);
      setOpen(false);
      setText('');
    },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (minutes: number) => api<Durations>(`/api/appointment-durations/${minutes}`, { method: 'DELETE' }),
    onSuccess: (data, minutes) => {
      queryClient.setQueryData(KEY, data);
      toast.success(`${minutes} min removido`, 'As consultas já marcadas não mudam.');
    },
    onError: (e: Error) => toast.error('Não foi possível remover', e.message),
  });

  const submit = () => {
    const n = Number(text.trim());
    if (!validDuration(n)) return setError('Use de 10 a 240 minutos, de 5 em 5 (ex.: 40, 45, 120).');
    if (list.includes(n)) {
      onChange(n);
      setOpen(false);
      setText('');
      return;
    }
    add.mutate(n);
  };

  return (
    <View style={{ gap: 8 }}>
      <AppText variant="label">{label}</AppText>
      <View style={styles.chips}>
        {list.map((m) => {
          const active = value === m;
          const removable = canRemove && custom.includes(m);
          return (
            <Pressable
              key={m}
              onPress={() => onChange(m)}
              onLongPress={
                removable
                  ? async () => {
                      const ok = await confirm({
                        title: `Remover ${m} min?`,
                        message: 'Sai das durações da clínica. As consultas já marcadas não mudam.',
                        confirmLabel: 'Remover',
                        destructive: true,
                      });
                      if (ok) remove.mutate(m);
                    }
                  : undefined
              }
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              accessibilityHint={removable ? 'Toque longo para remover' : undefined}
              style={[styles.chip, active && styles.chipActive]}>
              <AppText weight="semibold" tone={active ? 'inverse' : 'default'}>
                {m} min
              </AppText>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => {
            setError(undefined);
            setOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="Adicionar outra duração"
          style={[styles.chip, styles.chipAdd]}>
          <Plus size={14} color={colors.primary} />
          <AppText weight="semibold" tone="primary">
            Outra
          </AppText>
        </Pressable>
      </View>

      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title="Nova duração"
        footer={<Button title="Adicionar" onPress={submit} loading={add.isPending} disabled={!text.trim()} />}>
        <TextField
          label="Minutos"
          placeholder="Ex.: 45"
          keyboardType="number-pad"
          value={text}
          onChangeText={(v) => {
            setText(v.replace(/\D/g, ''));
            setError(undefined);
          }}
          error={error}
          hint="Fica salva para toda a clínica, na consulta avulsa e no pacote."
          autoFocus
          onSubmitEditing={submit}
        />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipAdd: { borderStyle: 'dashed', borderColor: colors.primary },
});
