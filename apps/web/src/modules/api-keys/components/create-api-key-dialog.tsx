import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { API_SCOPES, type ApiScope } from "@crm/shared/roles";
import {
  API_KEY_ROLES,
  isWriteScope,
  scopesByResource,
  type ApiKeyRole,
  type CreatedApiKey,
} from "@crm/shared/api/api-keys";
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
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useCreateApiKey } from "../api";
import { messages, resourceKey, type MessageKey } from "../messages";
import { SecretReveal } from "./secret-reveal";

export const EXPIRY_CHOICES = ["30", "90", "365", "custom", "never"] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

const EXPIRY_LABELS: Record<ExpiryChoice, MessageKey> = {
  "30": "expiry30",
  "90": "expiry90",
  "365": "expiry365",
  custom: "expiryCustom",
  never: "expiryNever",
};

const ROLE_LABELS: Record<ApiKeyRole, [MessageKey, MessageKey]> = {
  viewer: ["roleViewer", "roleViewerHint"],
  member: ["roleMember", "roleMemberHint"],
  manager: ["roleManager", "roleManagerHint"],
};

/**
 * The `expiresAt` to send: an ISO time, `null` for never, or undefined for the
 * server's default (one year). A custom date means the end of that local day;
 * an invalid date yields "invalid".
 */
export function expiryToIso(
  choice: ExpiryChoice,
  customDate: string,
  now = new Date(),
): string | null | undefined | "invalid" {
  if (choice === "never") return null;
  if (choice === "365") return undefined;
  if (choice === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customDate)) return "invalid";
    const end = new Date(`${customDate}T23:59:59`);
    return Number.isNaN(end.getTime()) || end <= now ? "invalid" : end.toISOString();
  }
  return new Date(now.getTime() + Number(choice) * 86_400_000).toISOString();
}

/** Applies a role change to the chosen scopes: viewers keep only read scopes. */
export function scopesForRole(role: ApiKeyRole, scopes: ApiScope[]): ApiScope[] {
  return role === "viewer" ? scopes.filter((scope) => !isWriteScope(scope)) : scopes;
}

const READ_SCOPES = API_SCOPES.filter((scope) => !isWriteScope(scope));

function ScopePicker(props: {
  role: ApiKeyRole;
  value: ApiScope[];
  onChange: (scopes: ApiScope[]) => void;
  error?: string[];
}) {
  const t = useT(messages);
  const selected = new Set(props.value);
  const toggle = (scope: ApiScope, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(scope);
    else next.delete(scope);
    props.onChange(API_SCOPES.filter((item) => next.has(item)));
  };
  const viewer = props.role === "viewer";
  return (
    <FieldSet className="gap-3" data-invalid={props.error ? true : undefined}>
      <FieldLegend variant="label" className="mb-0">
        {t("scopes")}
      </FieldLegend>
      <FieldDescription>{viewer ? t("scopesViewerHint") : t("scopesHint")}</FieldDescription>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="xs" variant="outline" onClick={() => props.onChange([...READ_SCOPES])}>
          {t("selectAllRead")}
        </Button>
        {!viewer ? (
          <Button type="button" size="xs" variant="outline" onClick={() => props.onChange([...API_SCOPES])}>
            {t("selectAllWrite")}
          </Button>
        ) : null}
        <Button type="button" size="xs" variant="ghost" onClick={() => props.onChange([])}>
          {t("clearScopes")}
        </Button>
      </div>
      <div className="rounded-md border">
        <div className="text-muted-foreground grid grid-cols-[1fr_4.5rem_4.5rem] gap-2 border-b px-3 py-2 text-xs font-medium">
          <span>{t("resource")}</span>
          <span className="text-center">{t("read")}</span>
          <span className="text-center">{t("write")}</span>
        </div>
        {scopesByResource().map((group) => {
          const label = t(resourceKey(group.resource));
          return (
            <div
              key={group.resource}
              className="grid grid-cols-[1fr_4.5rem_4.5rem] items-center gap-2 border-b px-3 py-1.5 text-sm last:border-b-0"
            >
              <span className="truncate">{label}</span>
              {[group.read, group.write].map((scope, index) => (
                <span key={index} className="flex justify-center">
                  {scope ? (
                    <Checkbox
                      aria-label={`${label}: ${t(index === 0 ? "read" : "write")}`}
                      checked={selected.has(scope as ApiScope)}
                      disabled={viewer && isWriteScope(scope)}
                      onCheckedChange={(checked) => toggle(scope as ApiScope, checked === true)}
                    />
                  ) : null}
                </span>
              ))}
            </div>
          );
        })}
      </div>
      <FieldError errors={props.error?.map((message) => ({ message }))} />
    </FieldSet>
  );
}

export function CreateApiKeyDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const create = useCreateApiKey();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [role, setRole] = useState<ApiKeyRole>("member");
  const [scopes, setScopes] = useState<ApiScope[]>([]);
  const [expiry, setExpiry] = useState<ExpiryChoice>("365");
  const [customDate, setCustomDate] = useState("");
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [created, setCreated] = useState<CreatedApiKey | null>(null);

  const reset = () => {
    setName("");
    setDescription("");
    setRole("member");
    setScopes([]);
    setExpiry("365");
    setCustomDate("");
    setFields({});
    setCreated(null);
    create.reset();
  };
  const onOpenChange = (open: boolean) => {
    props.onOpenChange(open);
    if (!open) window.setTimeout(reset, 200);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const expiresAt = expiryToIso(expiry, customDate);
    if (expiresAt === "invalid") {
      setFields({ expiresAt: [tc("required")] });
      return;
    }
    setFields({});
    try {
      const result = await create.mutateAsync({
        name: name.trim(),
        description: description.trim() || null,
        role,
        scopes,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
      setCreated(result);
      toast.success(t("created"));
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("createdTitle")}</DialogTitle>
              <DialogDescription>{created.apiKey.name}</DialogDescription>
            </DialogHeader>
            <SecretReveal label={t("token")} value={created.token} warning={t("createdWarning")} />
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t("done")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
            <DialogHeader>
              <DialogTitle>{t("create")}</DialogTitle>
              <DialogDescription>{t("description")}</DialogDescription>
            </DialogHeader>
            <Field data-invalid={fields.name ? true : undefined}>
              <FieldLabel htmlFor="api-key-name">{t("name")}</FieldLabel>
              <Input
                id="api-key-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
                aria-invalid={fields.name ? true : undefined}
                autoFocus
              />
              <FieldError errors={fields.name?.map((message) => ({ message }))} />
            </Field>
            <Field data-invalid={fields.description ? true : undefined}>
              <FieldLabel htmlFor="api-key-description">
                {t("descriptionLabel")}{" "}
                <span className="text-muted-foreground font-normal">({tc("optional")})</span>
              </FieldLabel>
              <Textarea
                id="api-key-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={1000}
                rows={2}
              />
              <FieldDescription>{t("descriptionHint")}</FieldDescription>
              <FieldError errors={fields.description?.map((message) => ({ message }))} />
            </Field>
            <FieldSet className="gap-3">
              <FieldLegend variant="label" className="mb-0">
                {t("role")}
              </FieldLegend>
              <RadioGroup
                value={role}
                onValueChange={(value) => {
                  const next = value as ApiKeyRole;
                  setRole(next);
                  setScopes((current) => scopesForRole(next, current));
                }}
              >
                {API_KEY_ROLES.map((option) => {
                  const [label, hint] = ROLE_LABELS[option];
                  return (
                    <div key={option} className="flex items-start gap-3">
                      <RadioGroupItem value={option} id={`api-key-role-${option}`} className="mt-0.5" />
                      <Label htmlFor={`api-key-role-${option}`} className="grid gap-0.5 font-normal">
                        <span className="font-medium">{t(label)}</span>
                        <span className="text-muted-foreground text-xs">{t(hint)}</span>
                      </Label>
                    </div>
                  );
                })}
              </RadioGroup>
              <FieldError errors={fields.role?.map((message) => ({ message }))} />
            </FieldSet>
            <ScopePicker role={role} value={scopes} onChange={setScopes} error={fields.scopes} />
            <Field data-invalid={fields.expiresAt ? true : undefined}>
              <FieldLabel htmlFor="api-key-expiry">{t("expiry")}</FieldLabel>
              <Select value={expiry} onValueChange={(value) => setExpiry(value as ExpiryChoice)}>
                <SelectTrigger id="api-key-expiry" className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {t(EXPIRY_LABELS[choice])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {expiry === "custom" ? (
                <>
                  <Label htmlFor="api-key-expiry-date" className="sr-only">
                    {t("expiryDate")}
                  </Label>
                  <Input
                    id="api-key-expiry-date"
                    type="date"
                    className="w-full sm:w-64"
                    value={customDate}
                    onChange={(event) => setCustomDate(event.target.value)}
                    aria-invalid={fields.expiresAt ? true : undefined}
                  />
                </>
              ) : null}
              {expiry === "never" ? <FieldDescription>{t("expiryNeverHint")}</FieldDescription> : null}
              <FieldError errors={fields.expiresAt?.map((message) => ({ message }))} />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {tc("cancel")}
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? <Spinner /> : null}
                {create.isPending ? t("creating") : tc("create")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
