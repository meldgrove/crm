import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { WEBHOOK_TOPICS, WEBHOOK_WILDCARD, type WebhookSubscribable } from "@crm/shared/webhooks";
import type { Webhook, WebhookWithSecret } from "@crm/shared/api/webhooks";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { SecretReveal } from "@/modules/api-keys/components/secret-reveal";
import { useCreateWebhook, useUpdateWebhook } from "../api";
import { messages, topicKeys } from "../messages";

/** Topics grouped by their record type, in catalog order. */
export function topicGroups(): { group: string; topics: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const topic of WEBHOOK_TOPICS) {
    const group = topic.slice(0, topic.indexOf("."));
    groups.set(group, [...(groups.get(group) ?? []), topic]);
  }
  return [...groups.entries()].map(([group, topics]) => ({ group, topics }));
}

/** Toggles one topic; choosing `*` replaces the selection, and any topic clears `*`. */
export function toggleTopic(selected: string[], topic: string, on: boolean): string[] {
  if (topic === WEBHOOK_WILDCARD) return on ? [WEBHOOK_WILDCARD] : [];
  const rest = selected.filter((item) => item !== topic && item !== WEBHOOK_WILDCARD);
  return on ? [...rest, topic] : rest;
}

function TopicPicker(props: { value: string[]; onChange: (topics: string[]) => void; error?: string[] }) {
  const t = useT(messages);
  const all = props.value.includes(WEBHOOK_WILDCARD);
  return (
    <FieldSet className="gap-3" data-invalid={props.error ? true : undefined}>
      <FieldLegend variant="label" className="mb-0">
        {t("topics")}
      </FieldLegend>
      <FieldDescription>{t("topicsHint")}</FieldDescription>
      <Field orientation="horizontal">
        <Checkbox
          id="webhook-topic-all"
          checked={all}
          onCheckedChange={(checked) =>
            props.onChange(toggleTopic(props.value, WEBHOOK_WILDCARD, checked === true))
          }
        />
        <FieldContent>
          <FieldLabel htmlFor="webhook-topic-all">{t("allTopics")}</FieldLabel>
          <FieldDescription>{t("allTopicsHint")}</FieldDescription>
        </FieldContent>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {topicGroups().map(({ group, topics }) => {
          const keys = topicKeys(topics[0]!);
          return (
            <fieldset key={group} className="grid gap-2" disabled={all}>
              <legend className="mb-1 text-sm font-medium">{keys ? t(keys.group) : group}</legend>
              {topics.map((topic) => {
                const id = `webhook-topic-${topic}`;
                const topicLabel = topicKeys(topic);
                return (
                  <div key={topic} className="flex items-start gap-2">
                    <Checkbox
                      id={id}
                      checked={all || props.value.includes(topic)}
                      disabled={all}
                      onCheckedChange={(checked) =>
                        props.onChange(toggleTopic(props.value, topic, checked === true))
                      }
                    />
                    <Label htmlFor={id} className="grid gap-0.5 font-normal">
                      <span>{topicLabel ? t(topicLabel.action) : topic}</span>
                      <code className="text-muted-foreground text-xs">{topic}</code>
                    </Label>
                  </div>
                );
              })}
            </fieldset>
          );
        })}
      </div>
      <FieldError errors={props.error?.map((message) => ({ message }))} />
    </FieldSet>
  );
}

/**
 * Creates a webhook (then shows its secret once) or edits one. The URL,
 * topics and the active switch follow the server's rules (docs/webhooks.md).
 */
function WebhookForm(props: {
  webhook?: Webhook;
  onDone: () => void;
  onCreated: (result: WebhookWithSecret) => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const create = useCreateWebhook();
  const update = useUpdateWebhook();
  const editing = props.webhook;
  const [name, setName] = useState(editing?.name ?? "");
  const [url, setUrl] = useState(editing?.url ?? "");
  const [topics, setTopics] = useState<string[]>(editing?.topics ?? []);
  const [isActive, setIsActive] = useState(editing?.isActive ?? true);
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const pending = create.isPending || update.isPending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFields({});
    const input = {
      name: name.trim(),
      url: url.trim(),
      topics: topics as WebhookSubscribable[],
      isActive,
    };
    try {
      if (editing) {
        await update.mutateAsync({ id: editing.id, ...input });
        toast.success(t("saved"));
        props.onDone();
      } else {
        const result = await create.mutateAsync(input);
        toast.success(t("created"));
        props.onCreated(result);
      }
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>{editing ? t("editTitle") : t("create")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={fields.name ? true : undefined}>
        <FieldLabel htmlFor="webhook-name">{t("name")}</FieldLabel>
        <Input
          id="webhook-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={200}
          required
          aria-invalid={fields.name ? true : undefined}
          autoFocus
        />
        <FieldError errors={fields.name?.map((message) => ({ message }))} />
      </Field>
      <Field data-invalid={fields.url ? true : undefined}>
        <FieldLabel htmlFor="webhook-url">{t("url")}</FieldLabel>
        <Input
          id="webhook-url"
          type="url"
          inputMode="url"
          placeholder="https://hooks.example.org/crm"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          maxLength={2000}
          required
          spellCheck={false}
          aria-invalid={fields.url ? true : undefined}
          aria-describedby="webhook-url-hint"
        />
        <FieldDescription id="webhook-url-hint">{t("urlHint")}</FieldDescription>
        <FieldError errors={fields.url?.map((message) => ({ message }))} />
      </Field>
      <TopicPicker value={topics} onChange={setTopics} error={fields.topics} />
      <Field orientation="horizontal">
        <Switch id="webhook-active" checked={isActive} onCheckedChange={setIsActive} />
        <FieldContent>
          <FieldLabel htmlFor="webhook-active">{t("active")}</FieldLabel>
          <FieldDescription>{t("activeHint")}</FieldDescription>
        </FieldContent>
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onDone}>
          {tc("cancel")}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : null}
          {editing ? tc("save") : tc("create")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The signing secret, shown once after creating or rotating. */
export function SecretDialog(props: { secret: WebhookWithSecret | null; onClose: () => void }) {
  const t = useT(messages);
  return (
    <Dialog open={props.secret !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("secretTitle")}</DialogTitle>
          <DialogDescription>{props.secret?.webhook.name}</DialogDescription>
        </DialogHeader>
        {props.secret ? (
          <SecretReveal label={t("secret")} value={props.secret.secret} warning={t("secretWarning")} />
        ) : null}
        <DialogFooter>
          <Button type="button" onClick={props.onClose}>
            {t("done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Create (`webhook` undefined) or edit dialog. After creating, the secret dialog takes over. */
export function WebhookDialog(props: {
  open: boolean;
  webhook?: Webhook;
  onOpenChange: (open: boolean) => void;
  onCreated?: (result: WebhookWithSecret) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {props.open ? (
          <WebhookForm
            key={props.webhook?.id ?? "new"}
            webhook={props.webhook}
            onDone={() => props.onOpenChange(false)}
            onCreated={(result) => {
              props.onOpenChange(false);
              props.onCreated?.(result);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
