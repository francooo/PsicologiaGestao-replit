import { useState, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { DEFAULT_DURATIONS, mergeDurations, validDuration } from "@shared/packages";

type Durations = { durations: number[]; custom: number[] };
export const DURATIONS_KEY = ["/api/appointment-durations"];

/** The clinic's session lengths (50/60/90 + "+ Outra"); falls back to the defaults while loading or offline. */
export function useDurations() {
  const q = useQuery<Durations>({
    queryKey: DURATIONS_KEY,
    queryFn: async () => {
      const res = await fetch("/api/appointment-durations", { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
    staleTime: 5 * 60_000,
  });
  return { durations: q.data?.durations ?? [...DEFAULT_DURATIONS], custom: q.data?.custom ?? [] };
}

/**
 * Session length as chips: the clinic's lengths, the one in use (even if not saved) and "+ Outra",
 * which saves a new length for the whole clinic and selects it. Admin/reception remove extras (×).
 */
export function DurationPicker({ value, onChange, label = "Duração" }: { value: number; onChange: (minutes: number) => void; label?: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { durations, custom } = useDurations();
  const canRemove = user?.role === "admin" || user?.role === "receptionist";
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = mergeDurations(durations, value > 0 ? [value] : []);

  const add = useMutation({
    mutationFn: async (minutes: number) => (await apiRequest("POST", "/api/appointment-durations", { minutes })).json() as Promise<Durations>,
    onSuccess: (data, minutes) => {
      queryClient.setQueryData(DURATIONS_KEY, data);
      onChange(minutes);
      setOpen(false);
      setText("");
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: async (minutes: number) => (await apiRequest("DELETE", `/api/appointment-durations/${minutes}`)).json() as Promise<Durations>,
    onSuccess: (data, minutes) => {
      queryClient.setQueryData(DURATIONS_KEY, data);
      toast({ title: `${minutes} min removido das durações da clínica`, description: "As consultas já marcadas não mudam." });
    },
    onError: (e) => toast({ title: "Não foi possível remover", description: errorMessage(e), variant: "destructive" }),
  });

  const submit = () => {
    const n = Number(text.trim());
    if (!validDuration(n)) return setError("Use de 10 a 240 minutos, de 5 em 5 (ex.: 40, 45, 120).");
    if (list.includes(n)) {
      onChange(n);
      setOpen(false);
      setText("");
      return;
    }
    add.mutate(n);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  };

  const chip = (active: boolean) =>
    cn(
      "inline-flex h-10 items-center gap-1 rounded-xl border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action",
      active ? "border-cp-action bg-cp-action text-white" : "border-cp-border bg-white text-cp-ink hover:bg-cp-hover",
    );

  return (
    <div>
      <span className="text-[13px] font-semibold text-cp-ink" id="duration-label">{label}</span>
      <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-labelledby="duration-label">
        {list.map((m) => {
          const removable = canRemove && custom.includes(m);
          return (
            <span key={m} className="group relative">
              <button type="button" aria-pressed={value === m} onClick={() => onChange(m)} className={chip(value === m)}>
                {m} min
              </button>
              {removable && (
                <button
                  type="button"
                  aria-label={`Remover ${m} minutos das durações da clínica`}
                  onClick={() => {
                    if (window.confirm(`Remover ${m} min das durações da clínica? As consultas já marcadas não mudam.`)) remove.mutate(m);
                  }}
                  className="absolute -right-1.5 -top-1.5 hidden h-5 w-5 items-center justify-center rounded-full border border-cp-border bg-white text-cp-muted shadow-sm hover:text-cp-danger focus-visible:flex group-hover:flex group-focus-within:flex"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          );
        })}
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setError(null);
          }}
        >
          <PopoverTrigger asChild>
            <button type="button" className={cn(chip(false), "border-dashed text-cp-action")}>
              <Plus className="h-3.5 w-3.5" /> Outra
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-64 space-y-2 p-3" align="start">
            <label htmlFor="duration-new" className="text-[13px] font-semibold text-cp-ink">Nova duração (minutos)</label>
            <div className="flex gap-2">
              <Input
                id="duration-new"
                type="number"
                inputMode="numeric"
                min={10}
                max={240}
                step={5}
                placeholder="Ex.: 45"
                value={text}
                autoFocus
                aria-invalid={!!error}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                }}
                onKeyDown={onKey}
              />
              <button type="button" onClick={submit} disabled={add.isPending || !text.trim()} className="inline-flex h-11 items-center rounded-xl bg-cp-action px-3 text-sm font-medium text-white hover:bg-cp-action-hover disabled:opacity-60">
                {add.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Adicionar"}
              </button>
            </div>
            {error ? (
              <p className="text-[12.5px] font-medium text-cp-danger">{error}</p>
            ) : (
              <p className="text-[12px] text-cp-muted">Fica salva para toda a clínica, na consulta avulsa e no pacote.</p>
            )}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
