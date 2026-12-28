import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import { Loader2, Printer } from "lucide-react";
import { cpButton } from "@/components/cp/PageHeader";
import { documentExtensions } from "@/components/documents/editor-extensions";
import { errorMessage } from "@/lib/api-error";
import type { GeneratedDoc } from "@/lib/document-templates";
import "@/components/documents/document.css";

// /documentos/:id/imprimir — the document on an A4 sheet with the clinic's header and the
// professional's signature. "Salvar como PDF" comes from the browser's print dialog.
export default function DocumentPrintPage() {
  const { id } = useParams<{ id: string }>();
  const doc = useQuery<GeneratedDoc>({ queryKey: [`/api/patients/generated-documents/${id}`], gcTime: 0 });

  useEffect(() => {
    if (doc.data) document.title = doc.data.title;
  }, [doc.data]);

  if (doc.isLoading) {
    return <div className="flex h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-cp-muted" /></div>;
  }
  if (doc.isError || !doc.data) {
    return <div className="flex h-screen items-center justify-center p-6 text-center text-[15px] text-cp-muted">{errorMessage(doc.error) || "Documento não encontrado."}</div>;
  }
  return <Sheet doc={doc.data} />;
}

function Sheet({ doc }: { doc: GeneratedDoc }) {
  const lh = doc.letterhead;
  const [logoReady, setLogoReady] = useState(!lh.logoUrl);
  const printed = useRef(false);
  const editor = useEditor({
    extensions: documentExtensions(),
    content: doc.content,
    editable: false,
    immediatelyRender: true,
    editorProps: { attributes: { class: "doc-page" } },
  });

  useEffect(() => {
    if (!editor || !logoReady || printed.current) return;
    printed.current = true;
    const t = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(t);
  }, [editor, logoReady]);

  return (
    <div className="min-h-screen bg-cp-bg py-2">
      <div className="doc-print-toolbar mx-auto flex max-w-[794px] items-center justify-between gap-3 px-2 py-3">
        <p className="text-[14px] text-cp-muted">No destino da impressão, escolha <strong>Salvar como PDF</strong>.</p>
        <button type="button" className={cpButton.primary} onClick={() => window.print()} data-testid="button-print">
          <Printer className="h-4 w-4" /> Imprimir ou salvar PDF
        </button>
      </div>

      <article className="doc-print-sheet">
        <header className="mb-8 flex items-center gap-4 border-b border-[#d5dce2] pb-4">
          {lh.logoUrl && (
            <img src={lh.logoUrl} alt="" className="h-14 w-auto max-w-[160px] object-contain" onLoad={() => setLogoReady(true)} onError={() => setLogoReady(true)} />
          )}
          <div>
            <p className="text-[17px] font-semibold text-[#1f2a33]">{lh.clinicName}</p>
            {lh.clinicCnpj && <p className="text-[12px] text-[#5b6873]">CNPJ {lh.clinicCnpj}</p>}
          </div>
        </header>

        <EditorContent editor={editor} />

        {lh.professionalName && (
          <footer className="doc-signature mt-16 flex flex-col items-center text-center text-[#1f2a33]">
            <span className="mb-2 block h-px w-72 bg-[#1f2a33]" aria-hidden="true" />
            <p className="text-[15px] font-semibold">{lh.professionalName}</p>
            <p className="text-[13px] text-[#5b6873]">
              {lh.professionalTitle}
              {lh.crp ? ` · CRP ${lh.crp}` : ""}
            </p>
          </footer>
        )}
      </article>
    </div>
  );
}
