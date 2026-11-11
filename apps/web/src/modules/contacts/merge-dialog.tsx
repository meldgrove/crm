import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Contact, DuplicateCandidate } from "@crm/shared/api/contacts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/states";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, errorMessage } from "@/lib/api";
import { isEmptyValue } from "@/lib/records";
import { contactKeys, contactQuery, MERGE_FIELDS, type MergeField } from "./api";
import { contactMessages } from "./messages";

/**
 * Fields whose value should come from the source: by default the ones the
 * kept contact lacks and the other one has.
 */
export function defaultTakeFromSource(target: Contact, source: Contact): MergeField[] {
  return MERGE_FIELDS.filter((key) => isEmptyValue(target[key]) && !isEmptyValue(source[key]));
}

export type MergeDialogProps = {
  pair: Pick<DuplicateCandidate, "contact" | "duplicate">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a merge, with the id of the contact that was kept. */
  onMerged?: (targetId: string) => void;
};

/** Merges two contacts: choose which one to keep and which values it takes from the other. */
export function MergeDialog({ pair, open, onOpenChange, onMerged }: MergeDialogProps) {
  const t = useT(contactMessages);
  const tc = useT(common);
  const format = useFormatter();
  const queryClient = useQueryClient();
  const first = useQuery({ ...contactQuery(pair.contact.id), enabled: open });
  const second = useQuery({ ...contactQuery(pair.duplicate.id), enabled: open });
  const [keepId, setKeepId] = useState(pair.contact.id);
  const [take, setTake] = useState<MergeField[]>([]);

  const target = keepId === pair.duplicate.id ? second.data : first.data;
  const source = keepId === pair.duplicate.id ? first.data : second.data;

  useEffect(() => {
    if (open) setKeepId(pair.contact.id);
  }, [open, pair.contact.id]);
  useEffect(() => {
    if (target && source) setTake(defaultTakeFromSource(target, source));
  }, [target, source]);

  const rows = useMemo(
    () =>
      target && source
        ? MERGE_FIELDS.filter((key) => !isEmptyValue(target[key]) || !isEmptyValue(source[key]))
        : [],
    [target, source],
  );

  const merge = useMutation({
    mutationFn: () =>
      api.post("/contacts/merge", { sourceId: source!.id, targetId: target!.id, takeFromSource: take }),
    onSuccess: () => {
      toast.success(t("merged"));
      void queryClient.invalidateQueries({ queryKey: contactKeys.all });
      onOpenChange(false);
      onMerged?.(target!.id);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const show = (key: MergeField, contact: Contact) => {
    const value = contact[key];
    if (isEmptyValue(value)) return <span className="text-muted-foreground">—</span>;
    return key === "birthday" ? format.date(value) : String(value);
  };
  const error = first.error ?? second.error;

  return (
    <Dialog open={open} onOpenChange={(next) => !merge.isPending && onOpenChange(next)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("mergeTitle")}</DialogTitle>
          <DialogDescription>{t("mergeDescription")}</DialogDescription>
        </DialogHeader>
        {error ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void first.refetch();
              void second.refetch();
            }}
          />
        ) : !target || !source ? (
          <LoadingState label={t("loadingPair")} />
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">{t("keep")}</legend>
              <RadioGroup value={keepId} onValueChange={setKeepId} className="grid gap-2 sm:grid-cols-2">
                {[first.data!, second.data!].map((contact) => (
                  <Label
                    key={contact.id}
                    htmlFor={`keep-${contact.id}`}
                    className="has-[[data-state=checked]]:border-primary flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal"
                  >
                    <RadioGroupItem
                      id={`keep-${contact.id}`}
                      value={contact.id}
                      aria-label={t("keepThis", { name: contact.name })}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{contact.name}</span>
                      <span className="text-muted-foreground truncate text-sm">{contact.email ?? "—"}</span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </fieldset>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] text-sm">
                <caption className="sr-only">{t("mergeTitle")}</caption>
                <thead>
                  <tr className="border-b text-left">
                    <th scope="col" className="py-2 pr-2 font-medium">
                      {t("field")}
                    </th>
                    <th scope="col" className="px-2 py-2 font-medium">
                      {target.name}
                    </th>
                    <th scope="col" className="px-2 py-2 font-medium">
                      {source.name}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((key) => {
                    const fromSource = take.includes(key);
                    const choice = !isEmptyValue(source[key]) && source[key] !== target[key];
                    const set = (useSource: boolean) =>
                      setTake((current) =>
                        useSource
                          ? [...current.filter((item) => item !== key), key]
                          : current.filter((item) => item !== key),
                      );
                    return (
                      <tr key={key} className="border-b align-top last:border-0">
                        <th scope="row" className="py-2 pr-2 text-left font-normal text-muted-foreground">
                          {t(key)}
                        </th>
                        {choice ? (
                          <td colSpan={2} className="px-2 py-2">
                            <RadioGroup
                              aria-label={t(key)}
                              value={fromSource ? "source" : "target"}
                              onValueChange={(value) => set(value === "source")}
                              className="grid grid-cols-2 gap-2"
                            >
                              <Label className="flex items-start gap-2 font-normal">
                                <RadioGroupItem value="target" aria-label={`${t(key)}: ${target.name}`} />
                                <span className="min-w-0 break-words">{show(key, target)}</span>
                              </Label>
                              <Label className="flex items-start gap-2 font-normal">
                                <RadioGroupItem
                                  value="source"
                                  aria-label={t("useValueFrom", { name: source.name }) + ` (${t(key)})`}
                                />
                                <span className="min-w-0 break-words">{show(key, source)}</span>
                              </Label>
                            </RadioGroup>
                          </td>
                        ) : (
                          <>
                            <td className="px-2 py-2 break-words">{show(key, target)}</td>
                            <td className="px-2 py-2 break-words">
                              {source[key] === target[key] ? (
                                <span className="text-muted-foreground">{t("sameValue")}</span>
                              ) : (
                                show(key, source)
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Alert>
              <AlertDescription>{t("mergeNote")}</AlertDescription>
            </Alert>
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={merge.isPending}
          >
            {tc("cancel")}
          </Button>
          <Button
            type="button"
            disabled={!target || !source || merge.isPending}
            onClick={() => merge.mutate()}
          >
            {merge.isPending ? <Spinner /> : null}
            {t("merge")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
