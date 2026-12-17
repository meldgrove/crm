import { useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical, ListPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { FORM_FIELD_TYPES, type FormFieldType } from "@crm/shared/api/forms";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { EmptyState } from "@meldgrove/ui/states";
import { useT } from "@/i18n";
import { cn } from "@meldgrove/ui/utils";
import { messages, type FormsT } from "../messages";
import { moveItem, newField, type DraftField } from "../lib";
import { FieldDialog } from "./field-dialog";

export type FieldEditorProps = {
  fields: DraftField[];
  onChange: (fields: DraftField[]) => void;
  readOnly?: boolean;
  /** Contact field labels by question id ("Fills Email"). */
  fills?: Record<string, string>;
  /** Messages per question id (e.g. from the server). */
  errors?: Record<string, string[]>;
  /** Questions whose type stays (they may have answers). */
  lockedTypes?: ReadonlySet<string>;
};

type RowActions = {
  onEdit: (field: DraftField) => void;
  onRemove: (field: DraftField) => void;
  onMove: (index: number, step: -1 | 1) => void;
};

function QuestionRow(props: {
  field: DraftField;
  index: number;
  count: number;
  readOnly?: boolean;
  fills?: string;
  errors?: string[];
  actions: RowActions;
}) {
  const t = useT(messages);
  const { field, index, count, actions } = props;
  const sortable = useSortable({ id: field.id, disabled: props.readOnly });
  const label = field.label || t("question");
  const errorId = `question-${field.id}-errors`;
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      className={cn(
        "bg-background flex items-start gap-2 rounded-md border p-2",
        sortable.isDragging && "relative z-10 shadow-md",
        props.errors?.length && "border-destructive",
      )}
      aria-describedby={props.errors?.length ? errorId : undefined}
    >
      {props.readOnly ? null : (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring mt-1 cursor-grab touch-none rounded-sm p-1 outline-none focus-visible:ring-2"
          aria-label={t("dragHandle", { label })}
          {...sortable.attributes}
          {...sortable.listeners}
        >
          <GripVertical className="size-4" />
        </button>
      )}
      <div className="min-w-0 flex-1 py-1">
        <p className="font-medium break-words">
          {label}
          {field.required ? (
            <span className="text-destructive" role="img" aria-label={t("required")}>
              {" *"}
            </span>
          ) : null}
        </p>
        <div className="mt-1 flex flex-wrap gap-1">
          <Badge variant="secondary">{t(`type_${field.type}`)}</Badge>
          {field.options.length ? (
            <Badge variant="outline">{t("optionCount", { count: field.options.length })}</Badge>
          ) : null}
          {props.fills ? <Badge variant="outline">{t("fills", { target: props.fills })}</Badge> : null}
        </div>
        {props.errors?.length ? (
          <ul id={errorId} className="text-destructive mt-1 text-sm">
            {props.errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        ) : null}
      </div>
      {props.readOnly ? null : (
        <div className="flex flex-wrap justify-end gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("moveUp", { label })}
            disabled={index === 0}
            onClick={() => actions.onMove(index, -1)}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("moveDown", { label })}
            disabled={index === count - 1}
            onClick={() => actions.onMove(index, 1)}
          >
            <ArrowDown />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("edit", { label })}
            onClick={() => actions.onEdit(field)}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("remove", { label })}
            onClick={() => actions.onRemove(field)}
          >
            <Trash2 />
          </Button>
        </div>
      )}
    </li>
  );
}

function announcements(t: FormsT, fields: DraftField[]): Announcements {
  const label = (id: string | number) => fields.find((field) => field.id === id)?.label || String(id);
  const position = (id: string | number | undefined) => fields.findIndex((field) => field.id === id) + 1;
  return {
    onDragStart: ({ active }) => t("dndPicked", { label: label(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? t("dndOver", { label: label(active.id), position: position(over.id) }) : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? t("dndDropped", { label: label(active.id), position: position(over.id) })
        : t("dndCancelled", { label: label(active.id) }),
    onDragCancel: ({ active }) => t("dndCancelled", { label: label(active.id) }),
  };
}

/** The menu that adds a question of a chosen type. */
function AddQuestionMenu({
  onPick,
  variant = "outline",
}: {
  onPick: (type: FormFieldType) => void;
  variant?: "outline" | "default";
}) {
  const t = useT(messages);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant={variant} size="sm">
          <Plus />
          {t("addQuestion")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {FORM_FIELD_TYPES.map((type) => (
          <DropdownMenuItem key={type} onSelect={() => onPick(type)}>
            {t(`type_${type}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The questions of a form: reorder by dragging (mouse, touch or keyboard)
 * or with the arrow buttons, add, edit and remove. Works on a draft; the
 * caller saves it.
 */
export function FieldEditor({ fields, onChange, readOnly, fills, errors, lockedTypes }: FieldEditorProps) {
  const t = useT(messages);
  const [editing, setEditing] = useState<{ field: DraftField; isNew: boolean } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = fields.findIndex((field) => field.id === active.id);
    const to = fields.findIndex((field) => field.id === over.id);
    if (from >= 0 && to >= 0) onChange(moveItem(fields, from, to));
  };
  const actions: RowActions = {
    onEdit: (field) => setEditing({ field, isNew: false }),
    onRemove: (field) => onChange(fields.filter((item) => item.id !== field.id)),
    onMove: (index, step) => onChange(moveItem(fields, index, index + step)),
  };
  const add = (type: FormFieldType) => setEditing({ field: newField(type, t), isNew: true });
  const apply = (field: DraftField) => {
    // Also a question that was removed elsewhere while it was edited here.
    if (!fields.some((item) => item.id === field.id)) onChange([...fields, field]);
    else onChange(fields.map((item) => (item.id === field.id ? field : item)));
    setEditing(null);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("questions")}</h2>
        {readOnly || fields.length === 0 ? null : <AddQuestionMenu onPick={add} />}
      </div>
      {fields.length === 0 ? (
        <EmptyState
          icon={<ListPlus />}
          title={t("noQuestions")}
          description={readOnly ? undefined : t("noQuestionsText")}
          action={readOnly ? undefined : <AddQuestionMenu onPick={add} variant="default" />}
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{
            announcements: announcements(t, fields),
            screenReaderInstructions: { draggable: t("dndInstructions") },
          }}
        >
          <SortableContext items={fields.map((field) => field.id)} strategy={verticalListSortingStrategy}>
            <ol className="flex flex-col gap-2" aria-label={t("questions")}>
              {fields.map((field, index) => (
                <QuestionRow
                  key={field.id}
                  field={field}
                  index={index}
                  count={fields.length}
                  readOnly={readOnly}
                  fills={fills?.[field.id]}
                  errors={errors?.[field.id]}
                  actions={actions}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      <FieldDialog
        field={editing ? (fields.find((item) => item.id === editing.field.id) ?? editing.field) : null}
        isNew={editing?.isNew ?? false}
        typeLocked={editing ? !editing.isNew && lockedTypes?.has(editing.field.id) : false}
        onApply={apply}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}
