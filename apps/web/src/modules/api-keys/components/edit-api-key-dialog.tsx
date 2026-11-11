import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import type { ApiKey } from "@crm/shared/api/api-keys";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useUpdateApiKey } from "../api";
import { messages } from "../messages";

function EditForm({ apiKey, onDone }: { apiKey: ApiKey; onDone: () => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const update = useUpdateApiKey();
  const [name, setName] = useState(apiKey.name);
  const [description, setDescription] = useState(apiKey.description ?? "");
  const [fields, setFields] = useState<Record<string, string[]>>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await update.mutateAsync({ id: apiKey.id, name: name.trim(), description: description.trim() || null });
      toast.success(t("saved"));
      onDone();
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>{t("editTitle")}</DialogTitle>
      </DialogHeader>
      <Field data-invalid={fields.name ? true : undefined}>
        <FieldLabel htmlFor="api-key-edit-name">{t("name")}</FieldLabel>
        <Input
          id="api-key-edit-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={200}
          required
          aria-invalid={fields.name ? true : undefined}
        />
        <FieldError errors={fields.name?.map((message) => ({ message }))} />
      </Field>
      <Field data-invalid={fields.description ? true : undefined}>
        <FieldLabel htmlFor="api-key-edit-description">{t("descriptionLabel")}</FieldLabel>
        <Textarea
          id="api-key-edit-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={1000}
          rows={3}
        />
        <FieldError errors={fields.description?.map((message) => ({ message }))} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {tc("cancel")}
        </Button>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? <Spinner /> : null}
          {update.isPending ? tc("saving") : tc("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditApiKeyDialog(props: { apiKey: ApiKey | null; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={props.apiKey !== null} onOpenChange={props.onOpenChange}>
      <DialogContent>
        {props.apiKey ? (
          <EditForm key={props.apiKey.id} apiKey={props.apiKey} onDone={() => props.onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
