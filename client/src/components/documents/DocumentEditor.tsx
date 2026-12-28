import { useEffect } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Braces,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Redo2,
  Underline,
  Undo2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DOCUMENT_FIELDS, type DocNode } from "@shared/document-content";
import { cn } from "@/lib/utils";
import { documentExtensions } from "./editor-extensions";
import "./document.css";

type Props = {
  /** Initial content; a new value with a different `docKey` resets the editor. */
  content: DocNode;
  docKey: string;
  onChange?: (doc: DocNode) => void;
  /** Templates: shows "Inserir campo". */
  allowFields?: boolean;
  editable?: boolean;
  className?: string;
};

export function DocumentEditor({ content, docKey, onChange, allowFields = false, editable = true, className }: Props) {
  const editor = useEditor(
    {
      extensions: documentExtensions(),
      content,
      editable,
      immediatelyRender: true,
      editorProps: {
        attributes: {
          class: "doc-page focus:outline-none",
          "aria-label": "Texto do documento",
          role: "textbox",
          "aria-multiline": "true",
        },
      },
      onUpdate: ({ editor }) => onChange?.(editor.getJSON() as DocNode),
    },
    [docKey],
  );

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  if (!editor) return null;
  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-xl border border-cp-border bg-white", className)}>
      {editable && <Toolbar editor={editor} allowFields={allowFields} />}
      <div className="min-h-0 flex-1 overflow-y-auto bg-cp-bg/60 p-3 sm:p-6">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}

function Toolbar({ editor, allowFields }: { editor: Editor; allowFields: boolean }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      p: e.isActive("paragraph"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      left: e.isActive({ textAlign: "left" }),
      center: e.isActive({ textAlign: "center" }),
      right: e.isActive({ textAlign: "right" }),
      justify: e.isActive({ textAlign: "justify" }),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const c = () => editor.chain().focus();
  const groups = Array.from(new Set(DOCUMENT_FIELDS.map((f) => f.group)));

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-cp-divider bg-white px-2 py-1.5" role="toolbar" aria-label="Formatação">
      <Btn label="Desfazer" onClick={() => c().undo().run()} disabled={!s.canUndo} icon={Undo2} />
      <Btn label="Refazer" onClick={() => c().redo().run()} disabled={!s.canRedo} icon={Redo2} />
      <Sep />
      <Btn label="Parágrafo" active={s.p} onClick={() => c().setParagraph().run()} icon={Pilcrow} />
      <Btn label="Título" active={s.h2} onClick={() => c().toggleHeading({ level: 2 }).run()} icon={Heading2} />
      <Btn label="Subtítulo" active={s.h3} onClick={() => c().toggleHeading({ level: 3 }).run()} icon={Heading3} />
      <Sep />
      <Btn label="Negrito" active={s.bold} onClick={() => c().toggleBold().run()} icon={Bold} />
      <Btn label="Itálico" active={s.italic} onClick={() => c().toggleItalic().run()} icon={Italic} />
      <Btn label="Sublinhado" active={s.underline} onClick={() => c().toggleUnderline().run()} icon={Underline} />
      <Sep />
      <Btn label="Lista" active={s.bullet} onClick={() => c().toggleBulletList().run()} icon={List} />
      <Btn label="Lista numerada" active={s.ordered} onClick={() => c().toggleOrderedList().run()} icon={ListOrdered} />
      <Btn label="Linha divisória" onClick={() => c().setHorizontalRule().run()} icon={Minus} />
      <Sep />
      <Btn label="Alinhar à esquerda" active={s.left} onClick={() => c().setTextAlign("left").run()} icon={AlignLeft} />
      <Btn label="Centralizar" active={s.center} onClick={() => c().setTextAlign("center").run()} icon={AlignCenter} />
      <Btn label="Alinhar à direita" active={s.right} onClick={() => c().setTextAlign("right").run()} icon={AlignRight} />
      <Btn label="Justificar" active={s.justify} onClick={() => c().setTextAlign("justify").run()} icon={AlignJustify} />
      {allowFields && (
        <>
          <Sep />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cp-sage-soft px-3 text-[13px] font-medium text-cp-sage-ink hover:bg-cp-sage/30"
                data-testid="button-insert-field"
              >
                <Braces className="h-4 w-4" /> Inserir campo
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
              {groups.map((g, i) => (
                <div key={g}>
                  {i > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="text-[12px] text-cp-muted">{g}</DropdownMenuLabel>
                  {DOCUMENT_FIELDS.filter((f) => f.group === g).map((f) => (
                    <DropdownMenuItem
                      key={f.key}
                      onSelect={() => c().insertContent({ type: "field", attrs: { key: f.key } }).insertContent(" ").run()}
                    >
                      {f.label}
                    </DropdownMenuItem>
                  ))}
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  );
}

const Sep = () => <span className="mx-1 h-5 w-px bg-cp-divider" aria-hidden="true" />;

function Btn({
  label,
  icon: Icon,
  onClick,
  active,
  disabled,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-lg text-cp-ink transition-colors hover:bg-cp-hover disabled:opacity-40",
        active && "bg-cp-action-soft text-cp-action",
      )}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}
