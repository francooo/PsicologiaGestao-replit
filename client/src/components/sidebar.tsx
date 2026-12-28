import { useAuth } from "@/hooks/use-auth";
import { usePlan } from "@/lib/plan";
import type { FeatureKey } from "@shared/plans";
import { cn } from "@/lib/utils";
import { Link, useLocation, useSearch } from "wouter";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  LayoutGrid,
  CalendarDays,
  Users,
  DoorOpen,
  BarChart3,
  Lock,
  Settings,
  LogOut,
  UserCircle,
  LineChart,
  FileText,
  ClipboardList,
  ContactRound,
  SquareKanban,
  ChevronDown,
  CalendarCheck2,
  BookOpen,
  Video,
  HandCoins,
  Building2,
  ReceiptText,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { BrandLogo } from "@/components/brand/brand-logo";

export default function Sidebar() {
  const { user, logoutMutation } = useAuth();
  const { can } = usePlan();
  const [location] = useLocation();
  const searchString = useSearch();
  const [agendamentosOpen, setAgendamentosOpen] = useState(false);

  const { data: meetings = [] } = useQuery<Array<{ status: string }>>({
    queryKey: ["/api/meetings"],
    queryFn: async () => {
      const res = await fetch("/api/meetings");
      if (!res.ok) return [];
      return res.json();
    },
    refetchInterval: 30000,
    enabled: !!(user),
  });
  const hasActiveMeeting = meetings.some((m) => m.status === "active");

  const isAppointmentsPath = location === '/appointments' || location.startsWith('/appointments');

  useEffect(() => {
    if (isAppointmentsPath) setAgendamentosOpen(true);
  }, [isAppointmentsPath]);

  const isActive = (path: string) => location === path;
  const isActiveTab = (tab: string) => {
    if (!isAppointmentsPath) return false;
    const params = new URLSearchParams(searchString);
    const currentTab = params.get('tab') || 'consultas';
    return currentTab === tab;
  };

  const handleLogout = () => logoutMutation.mutate();

  const userRole = user?.role || "";

  const getRoleLabel = (role?: string | null) => {
    switch (role) {
      case "admin": return "Admin";
      case "psychologist": return "Psicóloga";
      case "receptionist": return "Recepção";
      default: return role || "Usuário";
    }
  };

  const mainItems = [
    {
      name: "Pacientes",
      icon: <ContactRound className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/patients",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "CRM de leads",
      icon: <SquareKanban className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/crm",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Psicólogas",
      icon: <Users className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/admin/psicologas",
      roles: ["admin"],
    },
    {
      name: "Salas",
      icon: <DoorOpen className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/rooms",
      roles: ["admin"],
    },
  ];

  const financialItems = [
    {
      name: "Financeiro",
      icon: <BarChart3 className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/financial",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Fluxo de Caixa",
      icon: <LineChart className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/cash-flow",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Minhas Notas Fiscais",
      icon: <FileText className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/invoices",
      roles: ["admin", "psychologist", "receptionist"],
      feature: "invoices" as FeatureKey,
    },
    {
      name: "Fechamento do mês",
      icon: <CalendarCheck2 className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/fechamento",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Recibos (Receita Saúde)",
      icon: <ReceiptText className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/recibos",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Gestão de Notas",
      icon: <ClipboardList className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/admin/invoices",
      roles: ["admin"],
      feature: "invoices" as FeatureKey,
    },
    {
      name: "Comissões",
      icon: <HandCoins className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/admin/comissoes",
      roles: ["admin"],
      feature: "commissions" as FeatureKey,
    },
  ];

  const systemItems = [
    {
      name: "Permissões",
      icon: <Lock className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/permissions",
      roles: ["admin"],
    },
    {
      name: "Meu Perfil",
      icon: <UserCircle className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/perfil",
      roles: ["admin", "psychologist", "receptionist"],
    },
    {
      name: "Configurações",
      icon: <Settings className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />,
      href: "/profile",
      roles: ["admin", "psychologist", "receptionist"],
    },
  ];

  const visibleMain = mainItems.filter(i => i.roles.includes(userRole));
  const visibleFinancial = financialItems.filter(i => i.roles.includes(userRole));
  const visibleSystem = [
    // Platform (super) admin: manages the companies themselves
    ...(user?.isPlatformAdmin
      ? [{ name: "Empresas", icon: <Building2 className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />, href: "/admin/empresas", roles: [] }]
      : []),
    ...systemItems.filter(i => i.roles.includes(userRole)),
  ];

  // "Acolhimento" look: active item on soft sage, navy text
  const navLinkClass = (active: boolean) => cn(
    "flex items-center rounded-xl px-3 py-2.5 mb-0.5 text-[14px] font-medium text-cp-ink hover:bg-cp-hover transition-colors",
    active && "bg-cp-sage-soft/70 text-cp-ink hover:bg-cp-sage-soft/70"
  );

  return (
    // Same fixed w-64 slot as before (pages keep md:ml-64); the floating card lives inside it
    <aside className="hidden md:block w-64 h-screen fixed left-0 top-0 z-20 bg-cp-bg p-3">
      <div className="flex h-full flex-col overflow-y-auto rounded-2xl bg-white shadow-[0_10px_40px_-14px_rgba(31,51,71,0.18)]">
      {/* Brand */}
      <div className="px-5 pt-5 pb-4">
        <BrandLogo size="sm" />
      </div>

      {/* Active company (clínica) */}
      {user?.activeCompany && (
        <div className="mx-3 mb-3 flex items-center gap-3 rounded-xl bg-cp-hover px-3 py-2.5" data-testid="active-company">
          {user.activeCompany.logoUrl ? (
            <img src={user.activeCompany.logoUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg bg-white object-contain" />
          ) : (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cp-sage-soft">
              <Building2 className="h-4 w-4 text-cp-sage-ink" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[10px] uppercase tracking-[0.12em] text-cp-muted">Clínica</p>
            <p className="truncate text-[13px] font-semibold text-cp-ink" title={user.activeCompany.name}>{user.activeCompany.name}</p>
          </div>
          {(user.companies.length > 1 || user.isPlatformAdmin) && (
            <Link href="/selecionar-empresa" className="shrink-0 rounded-lg px-2 py-1 text-[12px] font-medium text-cp-action hover:bg-white" data-testid="link-switch-company">
              Trocar
            </Link>
          )}
        </div>
      )}

      {/* User */}
      <div className="mx-3 px-2 pb-4 border-b border-cp-divider">
        <div className="flex items-center gap-3">
          <Avatar className="w-11 h-11 border border-cp-divider bg-cp-action text-white">
            <AvatarImage src={user?.profileImage || undefined} alt={user?.fullName || "Usuário"} />
            <AvatarFallback showPsychologySymbol={false} className="text-sm font-semibold bg-primary text-white">
              {user?.fullName?.charAt(0) || "U"}
            </AvatarFallback>
          </Avatar>
          <div>
            <h3 className="text-[14px] font-semibold text-cp-ink leading-snug">{user?.fullName || "Usuário"}</h3>
            <p className="text-[12px] text-cp-muted">{getRoleLabel(user?.role)}</p>
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav className="py-3 text-sm flex-1">
        <ul className="px-2">
          {/* Dashboard */}
          <li>
            <Link href="/dashboard" className={navLinkClass(isActive('/dashboard') || isActive('/'))}>
              <LayoutGrid className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />
              Dashboard
            </Link>
          </li>

          {/* Agendamentos — grupo expansível */}
          <li className="mb-1">
            <button
              onClick={() => setAgendamentosOpen(o => !o)}
              className={cn(
                "flex items-center justify-between w-full rounded-xl px-3 py-2.5 text-[14px] font-medium text-cp-ink hover:bg-cp-hover transition-colors",
                isAppointmentsPath && "bg-cp-sage-soft/70 text-cp-ink"
              )}
            >
              <span className="flex items-center">
                <CalendarDays className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />
                Agendamentos
              </span>
              <ChevronDown
                className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", agendamentosOpen && "rotate-180")}
              />
            </button>

            {agendamentosOpen && (
              <ul className="mt-1 ml-7 border-l-2 border-cp-sage-soft pl-3 space-y-0.5">
                <li>
                  <Link
                    href="/appointments"
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5 rounded-r-md text-[13px] font-medium text-slate-500 hover:text-cp-ink hover:bg-cp-hover transition-colors",
                      isAppointmentsPath && !isActiveTab('rooms') && "text-cp-ink font-semibold bg-cp-sage-soft/60"
                    )}
                  >
                    <CalendarCheck2 className="w-4 h-4 flex-shrink-0" />
                    Minhas Consultas
                  </Link>
                </li>
                <li>
                  <Link
                    href="/appointments?tab=rooms"
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5 rounded-r-md text-[13px] font-medium text-slate-500 hover:text-cp-ink hover:bg-cp-hover transition-colors",
                      isActiveTab('rooms') && "text-cp-ink font-semibold bg-cp-sage-soft/60"
                    )}
                  >
                    <BookOpen className="w-4 h-4 flex-shrink-0" />
                    Reservas de Salas
                  </Link>
                </li>
              </ul>
            )}
          </li>

          {/* Reuniões */}
          <li>
            <Link
              href="/reunioes"
              className={cn(navLinkClass(isActive('/reunioes')), "justify-between")}
              data-testid="nav-reunioes"
            >
              <span className="flex items-center">
                <Video className="w-5 h-5 mr-3 text-cp-action flex-shrink-0" />
                Reuniões
              </span>
              {hasActiveMeeting && (
                <span className="flex items-center gap-1 bg-green-500 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                  <span className="w-1.5 h-1.5 bg-white rounded-full animate-pulse" />
                  Ativa
                </span>
              )}
            </Link>
          </li>

          {visibleMain.map(item => (
            <li key={item.href}>
              <Link href={item.href} className={navLinkClass(isActive(item.href))}>
                {item.icon}
                <span>{item.name}</span>
              </Link>
            </li>
          ))}
        </ul>

        {visibleFinancial.length > 0 && (
          <>
            <p className="mt-4 mb-1.5 px-5 text-[10px] font-semibold tracking-[0.22em] text-cp-subtle uppercase">Financeiro</p>
            <ul className="px-2">
              {visibleFinancial.map(item => (
                <li key={item.href}>
                  <Link href={item.href} className={navLinkClass(isActive(item.href))}>
                    {item.icon}
                    <span className="flex-1">{item.name}</span>
                    {"feature" in item && item.feature && !can(item.feature) && (
                      <Lock className="h-3.5 w-3.5 text-cp-subtle" aria-label="Fora do seu plano" />
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}

        {visibleSystem.length > 0 && (
          <>
            <p className="mt-4 mb-1.5 px-5 text-[10px] font-semibold tracking-[0.22em] text-cp-subtle uppercase">Sistema</p>
            <ul className="px-2">
              {visibleSystem.map(item => (
                <li key={item.href}>
                  <Link href={item.href} className={navLinkClass(isActive(item.href))}>
                    {item.icon}
                    <span>{item.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </nav>

      {/* Logout */}
      <div className="mx-3 border-t border-cp-divider py-3">
        <button
          onClick={handleLogout}
          className="w-full flex items-center rounded-xl px-3 py-2.5 text-[14px] font-medium text-cp-ink hover:bg-cp-hover"
        >
          <LogOut className="w-5 h-5 mr-3 text-cp-action" />
          <span>Sair</span>
        </button>
      </div>
      </div>
    </aside>
  );
}
