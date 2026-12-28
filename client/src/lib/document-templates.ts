import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { SYSTEM_TEMPLATES } from "@shared/document-templates";
import type { DocNode, DocumentFieldValues } from "@shared/document-content";
import { htmlToDoc } from "@/components/documents/editor-extensions";

// Documentos com modelos: merges the three levels of each template for the logged-in user —
// her own version > the clinic's text > the system default (shared/document-templates.ts).

export type TemplateRow = { key: string; title: string; content: DocNode; active: boolean; updatedAt: string };
export type TemplatesResponse = { clinic: TemplateRow[]; mine: TemplateRow[]; canEditClinic: boolean; canHaveOwn: boolean };

export type TemplateSource = "system" | "clinic" | "mine";
export type EffectiveTemplate = {
  key: string;
  title: string;
  description: string;
  content: DocNode;
  source: TemplateSource;
  /** System templates can go back to the default text; clinic ones can only be hidden. */
  isSystem: boolean;
  forGuardians: boolean;
  active: boolean;
  clinic: TemplateRow | null;
  mine: TemplateRow | null;
  /** What the clinic uses (clinic text or system default), for "Voltar ao modelo da clínica". */
  clinicContent: DocNode;
  clinicTitle: string;
};

export const TEMPLATES_KEY = ["/api/document-templates"] as const;

export function useDocumentTemplates(enabled = true) {
  const q = useQuery<TemplatesResponse>({ queryKey: TEMPLATES_KEY, enabled });
  const templates = useMemo<EffectiveTemplate[]>(() => {
    if (!q.data) return [];
    const clinic = new Map(q.data.clinic.map((r) => [r.key, r]));
    const mine = new Map(q.data.mine.map((r) => [r.key, r]));
    const sys = SYSTEM_TEMPLATES.map((t) => {
      const c = clinic.get(t.key) ?? null;
      const m = mine.get(t.key) ?? null;
      const clinicContent = c?.content ?? htmlToDoc(t.html);
      const clinicTitle = c?.title ?? t.title;
      return {
        key: t.key,
        title: m?.title ?? clinicTitle,
        description: t.description,
        content: m?.content ?? clinicContent,
        source: (m ? "mine" : c ? "clinic" : "system") as TemplateSource,
        isSystem: true,
        forGuardians: !!t.forGuardians,
        active: true,
        clinic: c,
        mine: m,
        clinicContent,
        clinicTitle,
      };
    });
    const custom = q.data.clinic
      .filter((r) => r.key.startsWith("custom_"))
      .sort((a, b) => Number(a.key.slice(7)) - Number(b.key.slice(7)))
      .map((c) => {
        const m = mine.get(c.key) ?? null;
        return {
          key: c.key,
          title: m?.title ?? c.title,
          description: "Modelo criado pela clínica.",
          content: m?.content ?? c.content,
          source: (m ? "mine" : "clinic") as TemplateSource,
          isSystem: false,
          forGuardians: false,
          active: c.active,
          clinic: c,
          mine: m,
          clinicContent: c.content,
          clinicTitle: c.title,
        };
      });
    return [...sys, ...custom];
  }, [q.data]);
  return { ...q, templates, canEditClinic: !!q.data?.canEditClinic, canHaveOwn: !!q.data?.canHaveOwn };
}

export const SOURCE_LABEL: Record<TemplateSource, string> = {
  system: "Texto padrão",
  clinic: "Modelo da clínica",
  mine: "Minha versão",
};

export type FieldsResponse = {
  values: DocumentFieldValues;
  sessions: { id: number; date: string; startTime: string; endTime: string }[];
  isMinorOrGuarded: boolean;
  ready: boolean;
};

export type GeneratedDocSummary = {
  id: number;
  title: string;
  templateKey: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
};

export type GeneratedDoc = {
  id: number;
  patientId: number;
  title: string;
  templateKey: string | null;
  content: DocNode;
  updatedAt: string;
  letterhead: {
    clinicName: string;
    clinicCnpj: string;
    logoUrl: string | null;
    professionalName: string;
    professionalTitle: string;
    crp: string;
  };
};
