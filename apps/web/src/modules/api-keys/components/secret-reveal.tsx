import { useId, useState, type ReactNode } from "react";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { secretMessages } from "../messages";

/** Copies text to the clipboard; resolves to false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A copy button for a value (code samples, ids). */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useT(secretMessages);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <InputGroupButton
      size="icon-xs"
      aria-label={label ?? t("copy")}
      title={copied ? t("copied") : (label ?? t("copy"))}
      onClick={() => void copy()}
    >
      {copied ? <Check /> : <Copy />}
    </InputGroupButton>
  );
}

/**
 * A secret shown once (API key token, webhook signing secret): a warning, the
 * value in a read-only field that selects itself on focus, and a copy button.
 */
export function SecretReveal(props: { label: ReactNode; value: string; warning: ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-3">
      <Alert>
        <TriangleAlert />
        <AlertDescription>{props.warning}</AlertDescription>
      </Alert>
      <div className="grid gap-2">
        <Label htmlFor={id}>{props.label}</Label>
        <InputGroup>
          <InputGroupInput
            id={id}
            readOnly
            value={props.value}
            className="font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
            spellCheck={false}
            autoComplete="off"
          />
          <InputGroupAddon align="inline-end">
            <CopyButton value={props.value} />
          </InputGroupAddon>
        </InputGroup>
      </div>
    </div>
  );
}
