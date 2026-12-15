import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import type { Organization, OrganizationPair, OrganizationPreview } from "@crm/shared/api/organizations";
import { Button } from "@meldgrove/ui/button";
import { Label } from "@meldgrove/ui/label";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@meldgrove/ui/dialog";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { RecordPicker } from "@/components/records/pickers";
import { useFieldCatalog } from "@/components/records/hooks";
import { FieldValue } from "@/components/records/field-value";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, errorMessage } from "@/lib/api";
import { loadFailed, detailValues, isEmptyValue, type Ref } from "@/lib/records";
import { organizationMessages } from "./messages";
import { SimilarOrganizations } from "./similar-organizations";

export function MergePicker({ record }: { record: Organization }) {
  const t = useT(organizationMessages);
  const [other, setOther] = useState<Ref | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <SimilarOrganizations
        name={record.name}
        email={record.email ?? ""}
        website={record.website ?? ""}
        excludeId={record.id}
        onSelect={setOther}
      />
      <Label htmlFor="merge-other">{t("mergeWith")}</Label>
      <RecordPicker
        id="merge-other"
        entityType="organization"
        value={other}
        excludeIds={[record.id]}
        onChange={setOther}
      />
      {other ? (
        <OrganizationMergeDialog
          pair={{ targetId: record.id, sourceId: other.id }}
          close={() => setOther(null)}
        />
      ) : null}
    </div>
  );
}

type Props = { pair: OrganizationPair; close: () => void };
export function OrganizationMergeDialog({ pair, close }: Props) {
  const t = useT(organizationMessages);
  const [swap, setSwap] = useState(false);
  const ids = swap ? { targetId: pair.sourceId, sourceId: pair.targetId } : pair;
  const preview = useQuery({
    queryKey: ["organizations", "merge", ids],
    queryFn: () => api.post<OrganizationPreview>("/organizations/merge/preview", ids),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("reviewPair")}</DialogTitle>
          <DialogDescription>{t("mergeHint")}</DialogDescription>
        </DialogHeader>
        {preview.isPending ? (
          <LoadingState />
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
        ) : (
          <Compare
            key={preview.data.revision}
            preview={preview.data}
            swap={() => setSwap(!swap)}
            close={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Compare({
  preview,
  swap,
  close,
}: {
  preview: OrganizationPreview;
  swap: () => void;
  close: () => void;
}) {
  const t = useT(organizationMessages);
  const tc = useT(common);
  const format = useFormatter();
  const catalog = useFieldCatalog("organization");
  const client = useQueryClient();
  const navigate = useNavigate();
  const { source, target, revision } = preview;
  const from = detailValues(source),
    kept = detailValues(target);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const fields =
    catalog.data?.fields.filter(
      ({ key }) =>
        ![
          "tags",
          "ownerId",
          "teamId",
          "parentId",
          "createdAt",
          "updatedAt",
          "createdBy",
          "updatedBy",
        ].includes(key) &&
        !isEmptyValue(from[key]) &&
        JSON.stringify(from[key]) !== JSON.stringify(kept[key]),
    ) ?? [];
  const fromSource = (key: string) => choices[key] ?? isEmptyValue(kept[key]);
  const merge = useMutation({
    mutationFn: () =>
      api.post("/organizations/merge", {
        sourceId: source.id,
        targetId: target.id,
        revision,
        takeFromSource: fields.filter((f) => fromSource(f.key)).map((f) => f.key),
      }),
    onError: (e) => toast.error(errorMessage(e)),
    onSuccess: () => {
      close();
      toast.success(t("mergeDone"));
      void client.invalidateQueries();
      void navigate({ to: "/organizations/$id", params: { id: target.id } });
    },
  });
  if (catalog.isPending) return <LoadingState />;
  if (loadFailed(catalog)) return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="[overflow-wrap:anywhere]">{t("keepOrg", { name: target.name })}</strong>
        <Button size="sm" variant="outline" onClick={swap} disabled={merge.isPending}>
          {t("swap")}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm font-medium">
        {[target, source].map((org) => (
          <span key={org.id} className="[overflow-wrap:anywhere]">
            {org.name}
            <span className="text-muted-foreground block font-normal">
              {org.website || org.email || org.addressCity || org.id.slice(0, 8)}
            </span>
          </span>
        ))}
      </div>
      {catalog.data.fields
        .filter((f) => f.key === "parentId" || f.key === "tags")
        .map((field) => {
          const value =
            field.key === "parentId"
              ? (target.parent ?? source.parent)
              : [...new Set([...target.tags, ...source.tags])];
          if (isEmptyValue(value)) return null;
          return (
            <div key={field.key} className="text-sm">
              <p className="mb-1 text-muted-foreground">{field.label}</p>
              <FieldValue field={field} plain value={value} />
            </div>
          );
        })}
      {fields.map((field) => (
        <fieldset key={field.key} className="min-w-0 border-t pt-2">
          <legend className="pr-2 text-sm text-muted-foreground">{field.label}</legend>
          <RadioGroup
            aria-label={field.label}
            className="grid grid-cols-2 gap-3"
            value={fromSource(field.key) ? "source" : "target"}
            onValueChange={(v) => setChoices({ ...choices, [field.key]: v === "source" })}
          >
            {(["target", "source"] as const).map((side) => (
              <Label
                key={side}
                className="flex min-w-0 items-start gap-2 rounded-md border p-2 font-normal has-[[data-state=checked]]:border-primary"
              >
                <RadioGroupItem
                  value={side}
                  aria-label={field.label + " · " + (side === "target" ? target.name : source.name)}
                />
                <span className="min-w-0 break-words">
                  <FieldValue field={field} plain value={(side === "target" ? kept : from)[field.key]} />
                </span>
              </Label>
            ))}
          </RadioGroup>
        </fieldset>
      ))}
      <p className="text-sm break-words">
        {t("mergeSummary", {
          name: source.name,
          contacts: format.number(preview.contacts),
          deals: format.number(preview.deals),
          children: format.number(preview.children),
          activities: format.number(preview.activities),
        })}
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={close} disabled={merge.isPending}>
          {tc("cancel")}
        </Button>
        <Button onClick={() => merge.mutate()} disabled={merge.isPending}>
          {t("confirmMerge")}
        </Button>
      </DialogFooter>
    </>
  );
}
