import { Switch, Route, Redirect } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import NotFound from "@/pages/not-found";
import AuthPage from "@/pages/auth-page";
import Dashboard from "@/pages/dashboard";
import Appointments from "@/pages/appointments";
import Rooms from "@/pages/rooms";
import Financial from "@/pages/financial";
import CashFlow from "@/pages/cash-flow";
import Permissions from "@/pages/permissions";
import Profile from "@/pages/profile";
import QuickBooking from "@/pages/quick-booking";
import PasswordRecovery from "@/pages/password-recovery";
import ResetPassword from "@/pages/reset-password";
import Invoices from "@/pages/invoices";
import Receipts from "@/pages/receipts";
import MonthlyClosing from "@/pages/monthly-closing";
import DocumentTemplatesPage from "@/pages/document-templates";
import DocumentPrintPage from "@/pages/document-print";
import AdminInvoices from "@/pages/admin-invoices";
import PatientsList from "@/pages/patients";
import CrmBoardPage from "@/pages/crm";
import CrmSettingsPage from "@/pages/crm/settings";
import PatientRecord from "@/pages/patients/record";
import Meetings from "@/pages/meetings";
import Perfil from "@/pages/perfil";
import AdminPsicologas from "@/pages/admin/psicologas";
import AdminComissoes from "@/pages/admin/comissoes";
import AdminEmpresas from "@/pages/admin/empresas";
import ResponderPage from "@/pages/responder";
import ConsentPage from "@/pages/consent";
import PatientIntakePage from "@/pages/patient-intake";
import SelectCompanyPage from "@/pages/select-company";
import SignupPage from "@/pages/signup";
import { PrivacyPage, TermsPage } from "@/pages/legal";
import { ProtectedRoute } from "./lib/protected-route";
import { AuthProvider } from "./hooks/use-auth";
import { AgentLauncher } from "@/components/agent/AgentLauncher";
import { ExpiryReminder } from "@/components/ExpiryReminder";
import { CompanyChangedNotice } from "@/components/CompanyChangedNotice";
import { ErrorBoundary } from "@/components/ErrorBoundary";

const ADMIN = ["admin"];

function Router() {
  return (
    <Switch>
      <ProtectedRoute path="/" component={Dashboard} />
      <ProtectedRoute path="/dashboard" component={Dashboard} />
      <ProtectedRoute path="/appointments" component={Appointments} />
      {/* Old psychologists page was retired; its create/delete now live in /admin/psicologas */}
      <Route path="/psychologists"><Redirect to="/admin/psicologas" /></Route>
      <ProtectedRoute path="/rooms" component={Rooms} roles={ADMIN} />
      <ProtectedRoute path="/financial" component={Financial} />
      <ProtectedRoute path="/cash-flow" component={CashFlow} />
      <ProtectedRoute path="/invoices" component={Invoices} feature="invoices" />
      <ProtectedRoute path="/recibos" component={Receipts} />
      <ProtectedRoute path="/fechamento" component={MonthlyClosing} />
      <ProtectedRoute path="/modelos-documentos" component={DocumentTemplatesPage} roles={["admin", "psychologist"]} />
      <ProtectedRoute path="/documentos/:id/imprimir" component={DocumentPrintPage} roles={["admin", "psychologist"]} />
      <ProtectedRoute path="/admin/invoices" component={AdminInvoices} roles={ADMIN} feature="invoices" />
      <ProtectedRoute path="/permissions" component={Permissions} roles={ADMIN} />

      <ProtectedRoute path="/profile" component={Profile} />
      <ProtectedRoute path="/patients" component={PatientsList} />
      <ProtectedRoute path="/crm/configuracoes" component={CrmSettingsPage} />
      <ProtectedRoute path="/crm" component={CrmBoardPage} />
      <ProtectedRoute path="/patients/:id/record" component={PatientRecord} />
      <ProtectedRoute path="/reunioes" component={Meetings} />
      <ProtectedRoute path="/perfil" component={Perfil} />
      <ProtectedRoute path="/admin/psicologas" component={AdminPsicologas} roles={ADMIN} />
      <ProtectedRoute path="/admin/comissoes" component={AdminComissoes} roles={ADMIN} feature="commissions" />
      <ProtectedRoute path="/admin/empresas" component={AdminEmpresas} platformOnly />
      <Route path="/selecionar-empresa" component={SelectCompanyPage} />
      <Route path="/assinar" component={SignupPage} />
      <Route path="/auth" component={AuthPage} />
      <Route path="/auth-page" component={AuthPage} />
      <Route path="/password-recovery" component={PasswordRecovery} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/quick-booking" component={QuickBooking} />
      <Route path="/responder/:token" component={ResponderPage} />
      <Route path="/consentimento/:token" component={ConsentPage} />
      <Route path="/cadastro/:token" component={PatientIntakePage} />
      <Route path="/privacidade" component={PrivacyPage} />
      <Route path="/termos" component={TermsPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Router />
          <AgentLauncher />
          <ExpiryReminder />
          <CompanyChangedNotice />
          <Toaster />
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
