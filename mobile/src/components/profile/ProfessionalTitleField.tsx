import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Segmented } from '@/components/ui/Segmented';
import { PROFESSIONAL_TITLE_OPTIONS, type ProfessionalTitle } from '@/utils/professional-title';
import { colors } from '@/theme/tokens';

/** Psicóloga(o) / Psicanalista choice: how this person is called for everyone in the clinic. */
export function ProfessionalTitleField({
  value,
  onChange,
  hint = 'É assim que a equipe e os pacientes verão o seu título.',
}: {
  value: string | null | undefined;
  onChange: (v: ProfessionalTitle) => void;
  hint?: string;
}) {
  return (
    <View style={{ gap: 6 }}>
      <AppText variant="label" style={{ color: colors.ink }}>
        Título profissional
      </AppText>
      <Segmented<ProfessionalTitle>
        segments={PROFESSIONAL_TITLE_OPTIONS}
        value={value === 'psicanalista' ? 'psicanalista' : 'psicologa'}
        onChange={onChange}
      />
      {!!hint && (
        <AppText variant="caption" tone="subtle">
          {hint}
        </AppText>
      )}
    </View>
  );
}
