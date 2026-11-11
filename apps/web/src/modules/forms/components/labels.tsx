import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import type { ContactOutcome, FormStatus } from "@crm/shared/api/forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/i18n";
import { messages } from "../messages";

const STATUS_VARIANTS: Record<FormStatus, "secondary" | "default" | "outline"> = {
  draft: "outline",
  published: "default",
  closed: "secondary",
};

export function FormStatusBadge({ status }: { status: FormStatus }) {
  const t = useT(messages);
  return <Badge variant={STATUS_VARIANTS[status]}>{t(`status_${status}`)}</Badge>;
}

/** "New contact" or "Unverified match" (with an explanation on hover and focus). */
export function OutcomeBadge({ outcome }: { outcome: ContactOutcome }) {
  const t = useT(messages);
  if (outcome === "created") return <Badge variant="secondary">{t("outcome_created")}</Badge>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          tabIndex={0}
          className="border-amber-500/60 text-amber-800 dark:text-amber-300"
          aria-description={t("unverifiedHint")}
        >
          {t("outcome_matched")}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{t("unverifiedHint")}</TooltipContent>
    </Tooltip>
  );
}

/** Copies text to the clipboard and confirms it. */
export function CopyButton({
  text,
  label,
  variant = "outline",
}: {
  text: string;
  label?: string;
  variant?: "outline" | "secondary" | "default";
}) {
  const t = useT(messages);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success(t("copied"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <Button type="button" variant={variant} onClick={() => void copy()}>
      {copied ? <Check /> : <Copy />}
      {label ?? t("copy")}
    </Button>
  );
}
