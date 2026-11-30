import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";
import { Redirect, Route } from "wouter";
import { AccessExpired } from "@/components/AccessExpired";
import { UpgradeRequired } from "@/components/UpgradeRequired";
import type { FeatureKey } from "@shared/plans";

export function ProtectedRoute({
  path,
  component: Component,
  roles,
  platformOnly,
  feature,
}: {
  path: string;
  component: () => React.JSX.Element;
  /** Roles allowed on this route; logged-in users without one go to the dashboard. */
  roles?: string[];
  /** Platform (super) admin pages: no active company needed. */
  platformOnly?: boolean;
  /** Plan feature the page needs; outside the plan the page shows the upgrade notice. */
  feature?: FeatureKey;
}) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <Route path={path}>
        <div className="flex items-center justify-center min-h-screen">
          <Loader2 className="h-8 w-8 animate-spin text-border" />
        </div>
      </Route>
    );
  }

  if (!user) {
    return (
      <Route path={path}>
        <Redirect to="/auth" />
      </Route>
    );
  }

  if (platformOnly) {
    return user.isPlatformAdmin ? <Route path={path} component={Component} /> : (
      <Route path={path}>
        <Redirect to="/" />
      </Route>
    );
  }

  // Every page works inside a company; pick one first (or learn there is none yet)
  if (!user.activeCompany) {
    return (
      <Route path={path}>
        <Redirect to="/selecionar-empresa" />
      </Route>
    );
  }

  // Blocked clinic: everyone in it sees the notice (the platform admin still gets in to support it)
  if (user.activeCompany.accessExpired && !user.isPlatformAdmin) {
    return (
      <Route path={path}>
        <AccessExpired />
      </Route>
    );
  }

  if (roles && !roles.includes(user.role)) {
    return (
      <Route path={path}>
        <Redirect to="/" />
      </Route>
    );
  }

  if (feature && !(user.activeCompany.features ?? []).includes(feature)) {
    return (
      <Route path={path}>
        <UpgradeRequired feature={feature} />
      </Route>
    );
  }

  return <Route path={path} component={Component} />;
}
