import { apiErrorFrom } from "@/lib/api-error";

// IA no atendimento (fase 4): the session summary is built one step per request (each block of the
// transcript, then the merge) to fit the AI rate limit; this loop calls until done, waiting when asked.

export type SummaryProgress = { step: number; total: number; waiting: boolean };

const running = new Map<number, Promise<void>>();

export function runSummary(transcriptId: number, opts: { restart?: boolean; onProgress?: (p: SummaryProgress) => void } = {}) {
  const current = running.get(transcriptId);
  if (current) return current; // already being built (e.g. right after "Encerrar")
  const job = (async () => {
    let restart = !!opts.restart;
    let waits = 0;
    for (let i = 0; i < 60; i++) {
      const res = await fetch(`/api/transcripts/${transcriptId}/summary`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restart }),
        credentials: "include",
      });
      const text = await res.text();
      if (res.ok) {
        const r = JSON.parse(text) as { done: boolean; step: number; total: number };
        restart = false;
        waits = 0;
        opts.onProgress?.({ step: r.step, total: r.total, waiting: false });
        if (r.done) return;
        continue;
      }
      const err = apiErrorFrom(res.status, text, res.statusText);
      if (res.status === 503 && err.body?.code === "RETRY" && waits < 8) {
        waits++;
        opts.onProgress?.({ step: 0, total: 0, waiting: true });
        await new Promise((r) => setTimeout(r, Number(err.body?.retryAfter ?? 20) * 1000));
        continue;
      }
      throw err;
    }
    throw new Error("O resumo demorou demais. Tente de novo.");
  })().finally(() => running.delete(transcriptId));
  running.set(transcriptId, job);
  return job;
}
