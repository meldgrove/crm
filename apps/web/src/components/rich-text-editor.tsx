import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Braces,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Strikethrough,
  TriangleAlert,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@meldgrove/ui/alert-dialog";
import { Button } from "@meldgrove/ui/button";
import { Toggle } from "@meldgrove/ui/toggle";
import { Separator } from "@meldgrove/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { defineMessages, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { EmailFrame } from "@/modules/emails/components/email-frame";
import { cn } from "@meldgrove/ui/utils";

const messages = defineMessages({
  en: {
    toolbar: "Formatting",
    bold: "Bold",
    italic: "Italic",
    underline: "Underline",
    strike: "Strikethrough",
    heading2: "Heading",
    heading3: "Subheading",
    bulletList: "Bulleted list",
    orderedList: "Numbered list",
    blockquote: "Quote",
    link: "Link",
    undo: "Undo",
    redo: "Redo",
    insertField: "Insert field",
    fields: "Merge fields",
    linkTitle: "Link",
    linkText: "Links open in a new tab. Use https://, mailto: or a merge field such as {{unsubscribe.url}}.",
    linkUrl: "Address",
    linkInvalid: "Enter an address that starts with https://, http:// or mailto:",
    removeLink: "Remove link",
    part_tables: "tables",
    part_images: "images",
    part_code: "code",
    part_other: "other formatting",
    keepNotice:
      "This text has parts the editor can't keep: {parts}. It is shown here and stays as it is unless you edit it.",
    editAnyway: "Edit anyway",
    editTitle: "Edit without these parts?",
    editText: "The editor removes {parts} from this text. Nothing is saved until you save.",
    editTables: "The words in a table stay, but without rows and columns.",
    editConfirm: "Remove and edit",
    preview: "Preview",
  },
  de: {
    toolbar: "Formatierung",
    bold: "Fett",
    italic: "Kursiv",
    underline: "Unterstrichen",
    strike: "Durchgestrichen",
    heading2: "Überschrift",
    heading3: "Zwischenüberschrift",
    bulletList: "Aufzählung",
    orderedList: "Nummerierte Liste",
    blockquote: "Zitat",
    link: "Link",
    undo: "Rückgängig",
    redo: "Wiederholen",
    insertField: "Feld einfügen",
    fields: "Platzhalter",
    linkTitle: "Link",
    linkText:
      "Links öffnen sich in einem neuen Tab. Verwende https://, mailto: oder einen Platzhalter wie {{unsubscribe.url}}.",
    linkUrl: "Adresse",
    linkInvalid: "Gib eine Adresse ein, die mit https://, http:// oder mailto: beginnt",
    removeLink: "Link entfernen",
    part_tables: "Tabellen",
    part_images: "Bilder",
    part_code: "Code",
    part_other: "andere Formatierungen",
    keepNotice:
      "Dieser Text hat Teile, die der Editor nicht behalten kann: {parts}. Er wird hier angezeigt und bleibt unverändert, solange du ihn nicht bearbeitest.",
    editAnyway: "Trotzdem bearbeiten",
    editTitle: "Ohne diese Teile bearbeiten?",
    editText: "Der Editor entfernt {parts} aus diesem Text. Gespeichert wird erst, wenn du speicherst.",
    editTables: "Die Wörter einer Tabelle bleiben, aber ohne Zeilen und Spalten.",
    editConfirm: "Entfernen und bearbeiten",
    preview: "Vorschau",
  },
});

/** A merge field the insert menu offers: inserted as `{{key}}`. */
export type MergeFieldOption = { key: string; label: string; group?: string };

const MERGE_FIELD_ONLY = /^\{\{[^{}]{1,100}\}\}$/;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Whether a link target is allowed: http(s), mailto, or exactly one merge field. */
export function isAllowedLink(url: string): boolean {
  const value = url.trim();
  return MERGE_FIELD_ONLY.test(value) || (SAFE_URL.test(value) && !/\s/.test(value));
}

/** What the editor below can hold. The server also allows tables, images and code (`core/sanitize.ts`). */
const KEPT = "p br strong b em i u s a ul ol li h2 h3 h4 blockquote hr".split(" ");
const PARTS = {
  tables: "table caption colgroup col thead tbody tfoot tr th td".split(" "),
  images: ["img"],
  code: ["code", "pre"],
};
type Part = keyof typeof PARTS | "other";

/** The parts of a text that the editor would drop, in a fixed order; empty for its own texts. */
function partsToLose(html: string): Part[] {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const tags = new Set([...body.querySelectorAll("*")].map((element) => element.localName));
  for (const tag of KEPT) tags.delete(tag);
  const parts: Part[] = [];
  for (const [part, names] of Object.entries(PARTS) as [Part, string[]][]) {
    // `filter` and not `some`: every name has to leave the set.
    if (names.filter((name) => tags.delete(name)).length > 0) parts.push(part);
  }
  if (tags.size > 0) parts.push("other");
  return parts;
}

/** Styles of rich text, in the editor and when showing stored rich text. */
export const richTextClass = cn(
  "text-sm leading-relaxed break-words",
  "[&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
  "[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold",
  "[&_h3]:mt-3 [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold",
  "[&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold",
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li_p]:my-0",
  "[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
  "[&_hr]:my-4 [&_hr]:border-border [&_img]:max-w-full",
  "[&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:px-2 [&_th]:py-1",
);

export type RichTextEditorProps = {
  /** HTML; an empty editor reports "". */
  value: string;
  onChange: (html: string) => void;
  /** Merge fields for the insert menu; without them the menu is hidden. */
  mergeFields?: MergeFieldOption[];
  placeholder?: string;
  /** Id of the editable area, for `<label htmlFor>`. */
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  /** Tailwind min-height class of the writing area. */
  minHeightClass?: string;
};

function LinkDialog(props: { editor: Editor; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const inputId = useId();
  const [url, setUrl] = useState("");
  const [invalid, setInvalid] = useState(false);
  const { editor } = props;
  const existing = editor.getAttributes("link").href as string | undefined;

  useEffect(() => {
    if (props.open) {
      setUrl(existing ?? "");
      setInvalid(false);
    }
  }, [props.open, existing]);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const href = url.trim();
    if (!isAllowedLink(href)) {
      setInvalid(true);
      return;
    }
    const chain = editor.chain().focus().extendMarkRange("link");
    if (editor.state.selection.empty && !existing) {
      chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.setLink({ href }).run();
    }
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={save} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("linkTitle")}</DialogTitle>
            <DialogDescription>{t("linkText")}</DialogDescription>
          </DialogHeader>
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={inputId}>{t("linkUrl")}</FieldLabel>
            <Input
              id={inputId}
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                setInvalid(false);
              }}
              placeholder="https://"
              inputMode="url"
              spellCheck={false}
              autoFocus
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? `${inputId}-error` : undefined}
            />
            {invalid ? (
              <FieldDescription id={`${inputId}-error`} className="text-destructive">
                {t("linkInvalid")}
              </FieldDescription>
            ) : null}
          </Field>
          <DialogFooter className="gap-2">
            {existing ? (
              <Button
                type="button"
                variant="outline"
                className="sm:mr-auto"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  props.onOpenChange(false);
                }}
              >
                {t("removeLink")}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit">{tc("save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Toolbar(props: { editor: Editor; mergeFields?: MergeFieldOption[]; disabled?: boolean }) {
  const t = useT(messages);
  const { editor } = props;
  const [linkOpen, setLinkOpen] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      strike: current.isActive("strike"),
      h2: current.isActive("heading", { level: 2 }),
      h3: current.isActive("heading", { level: 3 }),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      blockquote: current.isActive("blockquote"),
      link: current.isActive("link"),
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  const toggles = [
    { key: "bold", icon: Bold, active: state.bold, run: () => chain().toggleBold().run() },
    { key: "italic", icon: Italic, active: state.italic, run: () => chain().toggleItalic().run() },
    {
      key: "underline",
      icon: UnderlineIcon,
      active: state.underline,
      run: () => chain().toggleUnderline().run(),
    },
    { key: "strike", icon: Strikethrough, active: state.strike, run: () => chain().toggleStrike().run() },
    null,
    {
      key: "heading2",
      icon: Heading2,
      active: state.h2,
      run: () => chain().toggleHeading({ level: 2 }).run(),
    },
    {
      key: "heading3",
      icon: Heading3,
      active: state.h3,
      run: () => chain().toggleHeading({ level: 3 }).run(),
    },
    null,
    { key: "bulletList", icon: List, active: state.bulletList, run: () => chain().toggleBulletList().run() },
    {
      key: "orderedList",
      icon: ListOrdered,
      active: state.orderedList,
      run: () => chain().toggleOrderedList().run(),
    },
    { key: "blockquote", icon: Quote, active: state.blockquote, run: () => chain().toggleBlockquote().run() },
  ] as const;

  const groups = new Map<string, MergeFieldOption[]>();
  for (const field of props.mergeFields ?? []) {
    const group = field.group ?? "";
    groups.set(group, [...(groups.get(group) ?? []), field]);
  }

  return (
    <div
      role="toolbar"
      aria-label={t("toolbar")}
      className="bg-muted/40 flex flex-wrap items-center gap-0.5 border-b p-1"
    >
      {toggles.map((item, index) =>
        item === null ? (
          <Separator key={`separator-${index}`} orientation="vertical" className="mx-1 h-5" />
        ) : (
          <Toggle
            key={item.key}
            size="sm"
            pressed={item.active}
            onPressedChange={() => item.run()}
            aria-label={t(item.key)}
            title={t(item.key)}
            disabled={props.disabled}
          >
            <item.icon />
          </Toggle>
        ),
      )}
      <Toggle
        size="sm"
        pressed={state.link}
        onPressedChange={() => setLinkOpen(true)}
        aria-label={t("link")}
        title={t("link")}
        disabled={props.disabled}
      >
        <LinkIcon />
      </Toggle>
      <Separator orientation="vertical" className="mx-1 h-5" />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("undo")}
        title={t("undo")}
        disabled={props.disabled || !state.canUndo}
        onClick={() => chain().undo().run()}
      >
        <Undo2 />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("redo")}
        title={t("redo")}
        disabled={props.disabled || !state.canRedo}
        onClick={() => chain().redo().run()}
      >
        <Redo2 />
      </Button>
      {props.mergeFields && props.mergeFields.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="ml-auto" disabled={props.disabled}>
              <Braces />
              {t("insertField")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-80 w-64 overflow-y-auto"
            onCloseAutoFocus={(event) => {
              if (!editor.isDestroyed && editor.view.hasFocus()) event.preventDefault();
            }}
          >
            {[...groups].map(([group, fields], index) => (
              <div key={group || index}>
                {index > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuLabel>{group || t("fields")}</DropdownMenuLabel>
                {fields.map((field) => (
                  <DropdownMenuItem
                    key={field.key}
                    onSelect={() => {
                      editor.commands.insertContent(`{{${field.key}}}`);
                      // Tiptap's focus command waits a frame. A space typed
                      // meanwhile would select the same menu item again.
                      editor.view.focus();
                    }}
                    className="flex flex-col items-start gap-0"
                  >
                    <span>{field.label}</span>
                    <code className="text-muted-foreground text-xs">{`{{${field.key}}}`}</code>
                  </DropdownMenuItem>
                ))}
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <LinkDialog editor={editor} open={linkOpen} onOpenChange={setLinkOpen} />
    </div>
  );
}

/**
 * The rich-text editor of templates, emails and mailings:
 * bold, italic, underline, strikethrough, headings, lists, quotes, links,
 * undo/redo and an optional merge-field menu. Controlled: `value` is HTML,
 * `onChange` receives the new HTML (the server sanitizes it again). A text with
 * parts it cannot hold, written through the API, stays a preview until the
 * person agrees to lose them.
 */
export function RichTextEditor(props: RichTextEditorProps) {
  const { onChange } = props;
  const t = useT(messages);
  const tc = useT(common);
  const noticeId = useId();
  const [asking, setAsking] = useState(false);
  const parts = useMemo(() => partsToLose(props.value), [props.value]);
  // The question still names them while it closes after "Remove and edit".
  const namedParts = useRef(parts);
  if (parts.length > 0) namedParts.current = parts;
  const partNames = namedParts.current.map((part) => t(`part_${part}`)).join(", ");
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmitted = useRef(props.value);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
        code: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          isAllowedUri: (url) => isAllowedLink(url),
          HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
        },
      }),
      Placeholder.configure({ placeholder: props.placeholder ?? "" }),
    ],
    content: props.value,
    editable: !props.disabled,
    editorProps: {
      attributes: {
        ...(props.id ? { id: props.id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        ...(props["aria-label"] ? { "aria-label": props["aria-label"] } : {}),
        ...(props["aria-labelledby"] ? { "aria-labelledby": props["aria-labelledby"] } : {}),
        ...(props["aria-describedby"] ? { "aria-describedby": props["aria-describedby"] } : {}),
        ...(props.invalid ? { "aria-invalid": "true" } : {}),
        class: cn(
          richTextClass,
          "px-3 py-2 outline-none",
          props.minHeightClass ?? "min-h-48",
          "[&_.is-editor-empty:first-child]:before:text-muted-foreground [&_.is-editor-empty:first-child]:before:pointer-events-none [&_.is-editor-empty:first-child]:before:float-left [&_.is-editor-empty:first-child]:before:h-0 [&_.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]",
        ),
      },
    },
    onUpdate: ({ editor: current }) => report(current),
  });
  function report(current: Editor) {
    // The editor keeps an empty paragraph after lists and quotes to type into; it is not content.
    const html = current.isEmpty ? "" : current.getHTML().replace(/(<p><\/p>)+$/, "");
    lastEmitted.current = html;
    onChangeRef.current(html);
  }

  // A new value from outside (a template was chosen, the form was reset).
  useEffect(() => {
    if (!editor || props.value === lastEmitted.current) return;
    lastEmitted.current = props.value;
    editor.commands.setContent(props.value || "", { emitUpdate: false });
  }, [editor, props.value]);

  useEffect(() => {
    if (editor && editor.isEditable === Boolean(props.disabled)) editor.setEditable(!props.disabled, false);
  }, [editor, props.disabled]);

  const question = (
    <AlertDialog key="question" open={asking} onOpenChange={setAsking}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (parts.length > 0) return;
          // "Edit anyway" is gone; go on in the text.
          event.preventDefault();
          editor?.commands.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("editTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("editText", { parts: partNames })}{" "}
            {namedParts.current.includes("tables") ? t("editTables") : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => editor && report(editor)}>
            {t("editConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (parts.length > 0) {
    return (
      <div
        role="group"
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
        aria-describedby={[noticeId, props["aria-describedby"]].filter(Boolean).join(" ")}
        className={cn("grid gap-2", props.className)}
      >
        <Alert>
          <TriangleAlert />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span id={noticeId}>{t("keepNotice", { parts: partNames })}</span>
            {props.disabled ? null : (
              <Button type="button" size="sm" variant="outline" onClick={() => setAsking(true)}>
                {t("editAnyway")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
        <EmailFrame html={props.value} title={props["aria-label"] ?? t("preview")} />
        {question}
      </div>
    );
  }
  return (
    <div
      className={cn(
        "border-input dark:bg-input/30 overflow-hidden rounded-md border shadow-xs",
        "focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]",
        props.invalid && "border-destructive",
        props.disabled && "opacity-60",
        props.className,
      )}
    >
      {editor ? <Toolbar editor={editor} mergeFields={props.mergeFields} disabled={props.disabled} /> : null}
      <EditorContent editor={editor} />
      {question}
    </div>
  );
}

/** Shows stored rich text. Only for HTML the server sanitized (templates, notes, descriptions). */
export function RichTextView(props: { html: string; className?: string }) {
  return (
    <div className={cn(richTextClass, props.className)} dangerouslySetInnerHTML={{ __html: props.html }} />
  );
}
