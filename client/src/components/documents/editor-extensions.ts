import { Node, mergeAttributes, generateJSON, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { fieldLabel, type DocNode } from "@shared/document-content";

// Editor setup shared by the editor, the templates page and the print page. Only what the server
// accepts (shared/document-content.ts): paragraphs, headings 1–3, lists, line breaks, horizontal
// rule, bold/italic/underline, alignment and the automatic "field" chips. Pasted content outside
// this list is dropped by the editor itself.

/** Automatic field of a template: an inline chip, replaced by the patient's data on generation. */
export const FieldNode = Node.create({
  name: "field",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      key: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-field"),
        renderHTML: (attrs) => ({ "data-field": attrs.key }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-field]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "doc-field",
        contenteditable: "false",
      }),
      fieldLabel(String(node.attrs.key)),
    ];
  },
  renderText({ node }) {
    return `{${fieldLabel(String(node.attrs.key))}}`;
  },
});

export function documentExtensions(): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      blockquote: false,
      code: false,
      codeBlock: false,
      link: false,
      strike: false,
    }),
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right", "justify"] }),
    FieldNode,
  ];
}

/** System default text (trusted HTML constant) → editor JSON. */
export const htmlToDoc = (html: string) => generateJSON(html, documentExtensions()) as DocNode;

export const EMPTY_DOC: DocNode = { type: "doc", content: [{ type: "paragraph" }] };
