import { useAuth } from '@/auth/AuthProvider';

// Mirror of shared/plans.ts (the app can't import from the server folder). The server decides
// what each plan includes and sends the clinic's `features`; this only names them for the user.

export type FeatureKey = 'rooms' | 'team' | 'booking_link' | 'cash_flow_export' | 'invoices' | 'commissions' | 'ai';

const FEATURE_LABEL: Record<FeatureKey, string> = {
  rooms: 'Salas e reservas',
  team: 'Recepção e equipe com papéis',
  booking_link: 'Link de agendamento para o paciente',
  cash_flow_export: 'Exportação do fluxo de caixa',
  invoices: 'Notas fiscais e gestão de notas',
  commissions: 'Repasses e comissões',
  ai: 'Inteligência artificial',
};

const REQUIRED_PLAN: Record<FeatureKey, string> = {
  rooms: 'Intermediário',
  team: 'Intermediário',
  booking_link: 'Intermediário',
  cash_flow_export: 'Intermediário',
  invoices: 'Intermediário',
  commissions: 'Intermediário',
  ai: 'Expert',
};

export const upgradeText = (f: FeatureKey) => `${FEATURE_LABEL[f]} está disponível a partir do plano ${REQUIRED_PLAN[f]}.`;

/** What the active clinic's plan allows (a clinic without a plan has everything). */
export function usePlan() {
  const { user } = useAuth();
  const features = user?.activeCompany?.features;
  return { can: (f: FeatureKey) => !features || features.includes(f) };
}
