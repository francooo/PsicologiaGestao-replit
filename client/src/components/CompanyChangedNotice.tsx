import { useEffect, useRef } from "react";
import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { takeCompanyChangedNote } from "@/lib/company-guard";

/**
 * After company-guard reloaded the page (the clinic was switched in another tab), tells the
 * person which clinic they are in now and offers to go back to the one they were using.
 */
export function CompanyChangedNotice() {
  const { user, switchCompanyMutation } = useAuth();
  const shown = useRef(false);

  useEffect(() => {
    if (shown.current || !user?.activeCompany) return;
    shown.current = true;
    const note = takeCompanyChangedNote();
    if (!note) return;

    const now = user.activeCompany.name || note.now;
    const canGoBack = !!note.previousId && note.previousId !== user.activeCompany.id && !!note.previousName;

    toast({
      title: "A clínica ativa foi trocada em outra aba",
      description: now ? `Você está agora em ${now}.` : "A tela foi atualizada para a clínica ativa.",
      duration: 20000,
      action: canGoBack ? (
        <ToastAction
          altText={`Voltar para ${note.previousName}`}
          onClick={() => switchCompanyMutation.mutate(note.previousId!)}
        >
          Voltar para {note.previousName}
        </ToastAction>
      ) : undefined,
    });
  }, [user, switchCompanyMutation]);

  return null;
}
