import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { FieldDescriptor } from "@crm/shared/api/records";
import type { FieldOption, OptionColor } from "@crm/shared/custom-fields";
import type { Actor } from "@crm/shared/attribution";
import { isRecordType } from "@crm/shared/entities";
import { Badge } from "@meldgrove/ui/badge";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { isEmptyValue, isRef, recordPath } from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { recordMessages } from "./messages";

const OPTION_COLOR_CLASSES: Record<OptionColor, string> = {
  gray: "bg-muted text-foreground",
  blue: "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100",
  green: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-100",
  amber: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
  red: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100",
  purple: "bg-purple-100 text-purple-900 dark:bg-purple-950 dark:text-purple-100",
};

/** Swatch classes of an option color (also used by the options editor). */
export function optionColorClass(color: OptionColor | undefined): string {
  return OPTION_COLOR_CLASSES[color ?? "gray"];
}

/** A select option as a colored badge, with an "Archived" badge for retired options. */
export function OptionBadge({ option, value }: { option: FieldOption | undefined; value: string }) {
  const t = useT(recordMessages);
  return (
    <span className="inline-flex items-center gap-1">
      <Badge variant="outline" className={cn("border-transparent", optionColorClass(option?.color))}>
        {option?.label ?? value}
      </Badge>
      {option?.archived ? (
        <Badge variant="outline" className="text-muted-foreground">
          {t("archived")}
        </Badge>
      ) : null}
    </span>
  );
}

/** A readable label for who created or changed a record. */
export function useActorLabel() {
  const t = useT(recordMessages);
  const tc = useT(common);
  return (actor: Actor | null | undefined): string => {
    if (!actor) return t("actor_unknown");
    if (actor.kind === "user") return actor.label ?? tc("unknown");
    if (actor.kind === "api_key") return t("actor_api_key", { label: actor.label ?? "" }).trim();
    return t(`actor_${actor.kind}`);
  };
}

/** The currency of a currency field: a fixed code, the value of another field, or the default. */
export function currencyFor(
  field: Pick<FieldDescriptor, "currency">,
  values: Record<string, unknown> | undefined,
  fallback: string,
): string {
  if (field.currency && /^[A-Z]{3}$/.test(field.currency)) return field.currency;
  const fromField = field.currency ? values?.[field.currency] : undefined;
  return typeof fromField === "string" && /^[A-Z]{3}$/.test(fromField) ? fromField : fallback;
}

export type FieldValueProps = {
  field: Pick<FieldDescriptor, "kind" | "options" | "relation" | "currency">;
  value: unknown;
  /** Other values of the record, e.g. the currency code of an amount. */
  values?: Record<string, unknown>;
  /** No links (inside an editable cell). */
  plain?: boolean;
  /** One line, truncated (list cells). */
  compact?: boolean;
  className?: string;
};

/** Shows a field value by its kind, formatted with the person's preferences. */
export function FieldValue({ field, value, values, plain, compact, className }: FieldValueProps) {
  const format = useFormatter();
  const me = useMe();
  const tc = useT(common);
  const actorLabel = useActorLabel();

  if (field.kind === "boolean" && typeof value === "boolean") {
    return <span className={className}>{value ? tc("yes") : tc("no")}</span>;
  }
  if (isEmptyValue(value)) {
    return (
      <span className={cn("text-muted-foreground", className)} aria-label={tc("none")}>
        —
      </span>
    );
  }
  const text = (content: string) => (
    <span
      className={cn(compact ? "block truncate" : "break-words", className)}
      title={compact ? content : undefined}
    >
      {content}
    </span>
  );
  const badges = (items: ReactNode[]) => (
    <span className={cn("flex gap-1", compact ? "flex-nowrap overflow-hidden" : "flex-wrap", className)}>
      {items}
    </span>
  );

  switch (field.kind) {
    case "text":
    case "phone":
      return text(String(value));
    case "textarea":
      return compact ? (
        text(String(value))
      ) : (
        <span className={cn("whitespace-pre-line break-words", className)}>{String(value)}</span>
      );
    case "email":
      return plain ? (
        text(String(value))
      ) : (
        <a
          href={`mailto:${String(value)}`}
          className={cn(
            "text-primary underline-offset-4 hover:underline",
            compact && "block truncate",
            className,
          )}
        >
          {String(value)}
        </a>
      );
    case "url":
      return plain ? (
        text(String(value))
      ) : (
        <a
          // "www.example.org" (imported, or from the API) would otherwise open a page of the app.
          // A colon before a port ("www.example.org:8443") is not a scheme.
          href={/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(String(value)) ? String(value) : `https://${String(value)}`}
          target="_blank"
          rel="noreferrer noopener"
          className={cn(
            "text-primary underline-offset-4 hover:underline",
            compact ? "block truncate" : "break-all",
            className,
          )}
        >
          {String(value).replace(/^https?:\/\//, "")}
        </a>
      );
    case "number":
      return text(format.number(value as number));
    case "currency":
      return text(
        format.currency(value as number, currencyFor(field, values, me.organization.defaultCurrency)),
      );
    case "date":
      return text(format.date(value as string));
    case "datetime":
      return text(format.dateTime(value as string));
    case "boolean":
      return text(value ? tc("yes") : tc("no"));
    case "select": {
      const option = field.options?.find((candidate) => candidate.value === value);
      return (
        <span className={className}>
          <OptionBadge option={option} value={String(value)} />
        </span>
      );
    }
    case "multi_select": {
      const items = Array.isArray(value) ? value.map(String) : [String(value)];
      return badges(
        items.map((item) => (
          <OptionBadge
            key={item}
            option={field.options?.find((candidate) => candidate.value === item)}
            value={item}
          />
        )),
      );
    }
    case "tags": {
      const items = Array.isArray(value) ? value.map(String) : [String(value)];
      return badges(
        items.map((tag) => (
          <Badge key={tag} variant="secondary">
            {tag}
          </Badge>
        )),
      );
    }
    case "text_list":
      return text(Array.isArray(value) ? value.join(", ") : String(value));
    case "user":
    case "team":
      return text(isRef(value) ? value.label : String(value));
    case "relation": {
      if (!isRef(value)) return text(String(value));
      if (plain || !field.relation || !isRecordType(field.relation)) return text(value.label);
      return (
        <Link
          to={recordPath(field.relation, value.id)}
          className={cn(
            "text-primary underline-offset-4 hover:underline",
            compact && "block truncate",
            className,
          )}
        >
          {value.label}
        </Link>
      );
    }
    case "actor":
      return text(actorLabel(value as Actor));
  }
}
