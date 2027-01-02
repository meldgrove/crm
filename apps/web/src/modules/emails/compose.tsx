import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { SendEmailResult } from "@crm/shared/api/email";
import { lazyPart } from "@/components/lazy-part";
import type { ComposeEmailOptions } from "./components/compose-email-dialog";

/** With the rich-text editor, so in a file of its own. */
const ComposeEmailDialog = lazyPart(() => import("./components/compose-email-dialog"), "ComposeEmailDialog");

/**
 * Opens the compose dialog from anywhere:
 *
 *   const compose = useComposeEmail();
 *   <Button onClick={() => compose.open({ to: [{ contactId, email, name }] })}>Send email</Button>
 *   {compose.dialog}
 *
 * `available`: whether the page offers it to this person, to load it ahead only then.
 */
export function useComposeEmail({
  onSent,
  available = true,
}: { onSent?: (result: SendEmailResult) => void; available?: boolean } = {}): {
  open: (options?: ComposeEmailOptions) => void;
  dialog: ReactNode;
} {
  const [state, setState] = useState<{ open: boolean; options: ComposeEmailOptions; key: number }>({
    open: false,
    options: {},
    key: 0,
  });
  // Ready by the time someone clicks, without holding up the page.
  useEffect(() => {
    if (available) ComposeEmailDialog.preload();
  }, [available]);
  const open = useCallback(
    (options: ComposeEmailOptions = {}) =>
      setState((current) => ({ open: true, options, key: current.key + 1 })),
    [],
  );
  const dialog = state.key > 0 && (
    <ComposeEmailDialog
      key={state.key}
      open={state.open}
      onOpenChange={(value) => setState((current) => ({ ...current, open: value }))}
      options={state.options}
      onSent={onSent}
    />
  );
  return { open, dialog };
}
