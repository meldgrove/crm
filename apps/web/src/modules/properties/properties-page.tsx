import { useModuleEnabled } from "@/lib/modules";
import { useEffect, useState, type FormEvent } from "react";
import { createRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  FolderPlus,
  GripVertical,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { CUSTOM_FIELD_ENTITIES, type CustomFieldEntity } from "@crm/shared/entities";
import type { CustomFieldDefinition } from "@crm/shared/custom-fields";
import type { FieldPermission, PropertyGroup } from "@crm/shared/api/metadata";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
import { Field, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Label } from "@meldgrove/ui/label";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { useFieldCatalog } from "@/components/records/hooks";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { appRoute } from "@/routes/app";
import {
  customFieldsQuery,
  fieldPermissionsQuery,
  groupsQuery,
  propertyKeys,
  reorderedDisplayOrders,
} from "./api";
import { FieldDialog } from "./field-dialog";
import { PermissionsDialog } from "./permissions-dialog";
import { propertyMessages } from "./messages";

type T = ReturnType<typeof useT<typeof propertyMessages.en>>;

function GroupNameDialog({
  open,
  onOpenChange,
  group,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group?: PropertyGroup;
  onSubmit: (name: string) => Promise<void>;
}) {
  const t = useT(propertyMessages);
  const tc = useT(common);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(group?.name ?? "");
    setError(null);
  }, [open, group]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError(tc("required"));
      return;
    }
    setPending(true);
    try {
      await onSubmit(name.trim());
      onOpenChange(false);
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? (failure.fields?.name?.join(" ") ?? failure.message)
          : errorMessage(failure),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{group ? t("renameGroupTitle") : t("newGroupTitle")}</DialogTitle>
          </DialogHeader>
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor="group-name">{t("groupName")}</FieldLabel>
            <Input
              id="group-name"
              value={name}
              maxLength={200}
              autoFocus
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "group-name-error" : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {error ? <FieldError id="group-name-error">{error}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type RowActions = {
  onEdit: (field: CustomFieldDefinition) => void;
  onPermissions: (field: CustomFieldDefinition) => void;
  onArchive: (field: CustomFieldDefinition) => void;
  onMove: (field: CustomFieldDefinition, step: -1 | 1) => void;
};

function FieldRow({
  field,
  index,
  count,
  restricted,
  actions,
}: {
  field: CustomFieldDefinition;
  index: number;
  count: number;
  restricted: boolean;
  actions: RowActions;
}) {
  const t = useT(propertyMessages);
  const sortable = useSortable({ id: field.id });
  const label = field.label;
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      className={cn(
        "bg-background flex flex-wrap items-center gap-2 rounded-md border p-2",
        sortable.isDragging && "relative z-10 shadow-md",
        field.isArchived && "bg-muted/50",
      )}
    >
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring cursor-grab touch-none rounded-sm p-1 outline-none focus-visible:ring-2"
        aria-label={t("dragHandle", { label })}
        {...sortable.attributes}
        {...sortable.listeners}
      >
        <GripVertical className="size-4" />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("font-medium", field.isArchived && "text-muted-foreground")}>{label}</span>
          <Badge variant="secondary">{t(`type_${field.type}`)}</Badge>
          {field.isArchived ? <Badge variant="outline">{t("archived")}</Badge> : null}
          {field.isRequired ? <Badge variant="outline">{t("required")}</Badge> : null}
          {field.isSearchable ? <Badge variant="outline">{t("searchable")}</Badge> : null}
          {field.isVisibleInTable ? <Badge variant="outline">{t("inTable")}</Badge> : null}
          {restricted ? (
            <Badge variant="outline" className="gap-1">
              <ShieldCheck />
              {t("restricted")}
            </Badge>
          ) : null}
        </div>
        <code className="text-muted-foreground text-xs">{field.key}</code>
      </div>
      <div className="flex flex-wrap gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("moveUp", { label })}
          disabled={index === 0}
          onClick={() => actions.onMove(field, -1)}
        >
          <ArrowUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("moveDown", { label })}
          disabled={index === count - 1}
          onClick={() => actions.onMove(field, 1)}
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
          aria-label={t("permissions", { label })}
          onClick={() => actions.onPermissions(field)}
        >
          <ShieldCheck />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={field.isArchived ? t("unarchive", { label }) : t("archive", { label })}
          onClick={() => actions.onArchive(field)}
        >
          {field.isArchived ? <ArchiveRestore /> : <Archive />}
        </Button>
      </div>
    </li>
  );
}

function announcements(t: T, fields: CustomFieldDefinition[]): Announcements {
  const label = (id: string | number) => fields.find((field) => field.id === id)?.label ?? String(id);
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

function SortableFields({
  fields,
  restricted,
  actions,
  onReorder,
}: {
  fields: CustomFieldDefinition[];
  restricted: (field: CustomFieldDefinition) => boolean;
  actions: RowActions;
  onReorder: (ordered: CustomFieldDefinition[]) => void;
}) {
  const t = useT(propertyMessages);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = fields.findIndex((field) => field.id === active.id);
    const to = fields.findIndex((field) => field.id === over.id);
    if (from >= 0 && to >= 0) onReorder(arrayMove(fields, from, to));
  };
  return (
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
        <ul className="flex flex-col gap-2">
          {fields.map((field, index) => (
            <FieldRow
              key={field.id}
              field={field}
              index={index}
              count={fields.length}
              restricted={restricted(field)}
              actions={actions}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function EntityProperties({ entityType }: { entityType: CustomFieldEntity }) {
  const t = useT(propertyMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const fields = useQuery(customFieldsQuery(entityType));
  const groups = useQuery(groupsQuery(entityType));
  const permissions = useQuery(fieldPermissionsQuery(entityType));
  const catalog = useFieldCatalog(entityType);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<{ field?: CustomFieldDefinition; groupId: string | null } | null>(
    null,
  );
  const [groupDialog, setGroupDialog] = useState<{ group?: PropertyGroup } | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<PropertyGroup | null>(null);
  const [permissionsFor, setPermissionsFor] = useState<{ key: string; label: string } | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: propertyKeys.entity(entityType) });
  const restrictedKeys = new Set(
    (permissions.data ?? [])
      .filter((entry: FieldPermission) => entry.principals.length > 0)
      .map((entry) => entry.fieldKey),
  );

  if (fields.isPending || groups.isPending) return <LoadingState />;
  if (loadFailed(fields)) return <ErrorState error={fields.error} onRetry={() => void fields.refetch()} />;
  if (loadFailed(groups)) return <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />;

  const sortedGroups = [...groups.data].sort((a, b) => a.displayOrder - b.displayOrder);
  const visible = [...fields.data]
    .filter((field) => showArchived || !field.isArchived)
    .sort((a, b) => a.displayOrder - b.displayOrder || a.label.localeCompare(b.label));
  const knownGroups = new Set(sortedGroups.map((group) => group.id));
  const sections = [
    ...sortedGroups.map((group) => ({
      group,
      fields: visible.filter((field) => field.groupId === group.id),
    })),
    { group: null, fields: visible.filter((field) => !field.groupId || !knownGroups.has(field.groupId)) },
  ];

  const saveOrder = async (ordered: CustomFieldDefinition[]) => {
    const orders = reorderedDisplayOrders(ordered);
    queryClient.setQueryData<CustomFieldDefinition[]>(propertyKeys.fields(entityType), (old) =>
      old?.map((field) => (orders.has(field.id) ? { ...field, displayOrder: orders.get(field.id)! } : field)),
    );
    try {
      await Promise.all(
        ordered
          .filter((field) => orders.get(field.id) !== field.displayOrder)
          .map((field) =>
            api.patch(`/metadata/custom-fields/${field.id}`, { displayOrder: orders.get(field.id) }),
          ),
      );
      toast.success(t("orderSaved"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      void refresh();
    }
  };

  const actionsFor = (sectionFields: CustomFieldDefinition[]): RowActions => ({
    onEdit: (field) => setEditing({ field, groupId: field.groupId }),
    onPermissions: (field) => setPermissionsFor({ key: `custom.${field.key}`, label: field.label }),
    onArchive: async (field) => {
      try {
        await api.post(`/metadata/custom-fields/${field.id}/${field.isArchived ? "unarchive" : "archive"}`);
        toast.success(
          field.isArchived
            ? t("unarchivedDone", { label: field.label })
            : t("archivedDone", { label: field.label }),
        );
        await refresh();
      } catch (error) {
        toast.error(errorMessage(error));
      }
    },
    onMove: (field, step) => {
      const index = sectionFields.findIndex((candidate) => candidate.id === field.id);
      const target = index + step;
      if (index < 0 || target < 0 || target >= sectionFields.length) return;
      void saveOrder(arrayMove(sectionFields, index, target));
    },
  });

  const moveGroup = async (index: number, step: -1 | 1) => {
    const ordered = arrayMove(sortedGroups, index, index + step);
    try {
      await api.put(`/metadata/${entityType}/groups/order`, { ids: ordered.map((group) => group.id) });
      toast.success(t("orderSaved"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      void refresh();
    }
  };

  const builtIn = (catalog.data?.fields ?? []).filter((field) => field.source === "core" && field.editable);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => setEditing({ groupId: null })}>
          <Plus />
          {t("newProperty")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setGroupDialog({})}>
          <FolderPlus />
          {t("newGroup")}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Switch id={`archived-${entityType}`} checked={showArchived} onCheckedChange={setShowArchived} />
          <Label htmlFor={`archived-${entityType}`} className="font-normal">
            {t("showArchived")}
          </Label>
        </div>
      </div>
      {fields.data.length === 0 && sortedGroups.length === 0 ? (
        <EmptyState title={t("noProperties")} description={t("noPropertiesText")} />
      ) : (
        sections.map(({ group, fields: sectionFields }, sectionIndex) =>
          !group && sectionFields.length === 0 ? null : (
            <Card key={group?.id ?? "none"}>
              <CardHeader>
                <CardTitle>{group?.name ?? t("noGroup")}</CardTitle>
                {group ? (
                  <CardAction className="flex flex-wrap gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("moveGroupUp", { name: group.name })}
                      disabled={sectionIndex === 0}
                      onClick={() => void moveGroup(sectionIndex, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("moveGroupDown", { name: group.name })}
                      disabled={sectionIndex === sortedGroups.length - 1}
                      onClick={() => void moveGroup(sectionIndex, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("renameGroup", { name: group.name })}
                      onClick={() => setGroupDialog({ group })}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("deleteGroup", { name: group.name })}
                      onClick={() => setDeletingGroup(group)}
                    >
                      <Trash2 />
                    </Button>
                  </CardAction>
                ) : null}
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {sectionFields.length ? (
                  <SortableFields
                    fields={sectionFields}
                    restricted={(field) => restrictedKeys.has(`custom.${field.key}`)}
                    actions={actionsFor(sectionFields)}
                    onReorder={(ordered) => void saveOrder(ordered)}
                  />
                ) : (
                  <p className="text-muted-foreground text-sm">{t("emptyGroup")}</p>
                )}
                {group ? (
                  <div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditing({ groupId: group.id })}
                    >
                      <Plus />
                      {t("newProperty")}
                    </Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ),
        )
      )}
      {builtIn.length ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("builtIn")}</CardTitle>
            <CardDescription>{t("builtInText")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {builtIn.map((field) => (
                <li key={field.key} className="flex items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 truncate">{field.label}</span>
                  {restrictedKeys.has(field.key) ? (
                    <Badge variant="outline" className="gap-1">
                      <ShieldCheck />
                      {t("restricted")}
                    </Badge>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("permissions", { label: field.label })}
                    onClick={() => setPermissionsFor({ key: field.key, label: field.label })}
                  >
                    <ShieldCheck />
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <FieldDialog
        entityType={entityType}
        field={editing?.field}
        defaultGroupId={editing?.groupId ?? null}
        groups={sortedGroups}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <GroupNameDialog
        open={groupDialog !== null}
        onOpenChange={(open) => !open && setGroupDialog(null)}
        group={groupDialog?.group}
        onSubmit={async (name) => {
          if (groupDialog?.group) await api.patch(`/metadata/groups/${groupDialog.group.id}`, { name });
          else await api.post(`/metadata/${entityType}/groups`, { name });
          toast.success(t("groupSaved"));
          await refresh();
        }}
      />
      <ConfirmDialog
        open={deletingGroup !== null}
        onOpenChange={(open) => !open && setDeletingGroup(null)}
        title={t("deleteGroupTitle", { name: deletingGroup?.name ?? "" })}
        description={t("deleteGroupText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          if (!deletingGroup) return;
          try {
            await api.delete(`/metadata/groups/${deletingGroup.id}`);
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
          toast.success(t("groupDeleted"));
          await refresh();
        }}
      />
      {permissionsFor ? (
        <PermissionsDialog
          entityType={entityType}
          fieldKey={permissionsFor.key}
          label={permissionsFor.label}
          open
          onOpenChange={(open) => !open && setPermissionsFor(null)}
        />
      ) : null}
    </div>
  );
}

function PropertiesPage() {
  const t = useT(propertyMessages);
  const isAdmin = useHasRole("admin");
  const deals = useModuleEnabled("deals");
  const entities = CUSTOM_FIELD_ENTITIES.filter((entity) => deals || entity !== "deal");
  const { type: requested = "contact" } = propertiesRoute.useSearch();
  const type = entities.includes(requested) ? requested : "contact";
  const navigate = propertiesRoute.useNavigate();
  if (!isAdmin) {
    return (
      <Page>
        <EmptyState title={t("title")} description={t("adminsOnly")} />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <Tabs
        value={type}
        onValueChange={(next) =>
          void navigate({ search: { type: next as CustomFieldEntity }, replace: true })
        }
      >
        <TabsList className="max-w-full overflow-x-auto">
          {entities.map((entity) => (
            <TabsTrigger key={entity} value={entity}>
              {t(`entity_${entity}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        {entities.map((entity) => (
          <TabsContent key={entity} value={entity} className="mt-4">
            {entity === type ? <EntityProperties entityType={entity} /> : null}
          </TabsContent>
        ))}
      </Tabs>
    </Page>
  );
}

export const propertiesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/properties",
  validateSearch: z.object({ type: z.enum(CUSTOM_FIELD_ENTITIES).optional().catch(undefined) }),
  component: PropertiesPage,
});
