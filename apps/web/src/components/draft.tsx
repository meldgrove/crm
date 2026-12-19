import { useCallback, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Dialog, DialogContent } from "@meldgrove/ui/dialog";
import { defineMessages, useT } from "@/i18n";
import { ApiError, errorMessage } from "@/lib/api";
import { sameValues, UnsavedScope, useUnsavedChanges } from "@/lib/unsaved";

/**
 * What a person is typing over something that is saved. Every editor of saved
 * data uses `useDraft`: typed text is never replaced by itself, not by a
 * background refresh and not by somebody else's save.
 */

const messages = defineMessages({
  en: {
    conflict: "Someone else changed this in the meantime. Reloading replaces what you typed here.",
    reload: "Reload",
    discardTitle: "Close without saving?",
    discardText: "What you typed here is not saved yet. It is lost when you close this.",
    discard: "Close without saving",
  },
  de: {
    conflict: "Jemand anderes hat das inzwischen geändert. Beim Neuladen gehen deine Eingaben hier verloren.",
    reload: "Neu laden",
    discardTitle: "Ohne Speichern schließen?",
    discardText: "Deine Eingaben sind noch nicht gespeichert. Sie gehen verloren, wenn du das hier schließt.",
    discard: "Ohne Speichern schließen",
  },
});

type Draft<V> = {
  /** The saved values the draft started from; undefined for something new. */
  initial: V | undefined;
  /** What counts as untouched: the saved values, or the prefilled ones of something new. */
  start: V;
  values: V;
  version: number | undefined;
  /** The server refused a save because the saved version changed. */
  rejected: boolean;
  /** The saved values before the last save here; the page may still show them for a moment. */
  outdated: V | undefined;
};

export type DraftOptions<S, V> = {
  /** The version the server counts. Without one, the saved values are compared. */
  versionOf?: (saved: S) => number;
  /** Loads the newer version for "Reload". Without it, the `saved` the page has by then is taken. */
  onReload?: () => Promise<S>;
  /** Values that are the same to the server although they differ here, such as untrimmed text. */
  same?: (a: V, b: V) => boolean;
  /** The editor sits in a tab of a record page: see `useUnsavedChanges`. */
  inTab?: boolean;
};

/**
 * The draft of `saved`, which the page keeps up to date (a query's data), or of
 * something new when `saved` is undefined. `read` turns it into form values.
 * Give the editor the record's ID as `key` when the page can show another one.
 *
 * - Nothing typed: a newer `saved` shows by itself.
 * - Something typed: it stays, and `conflict` is true. Show `DraftConflict`
 *   with `reload` and don't save until then.
 *
 * It also asks before typed text is lost (`useUnsavedChanges`).
 */
export function useDraft<S, V extends object>(
  saved: S | undefined,
  read: (saved?: S) => V,
  { versionOf, onReload, same: equal, inTab }: DraftOptions<S, V> = {},
) {
  const same = (a: V, b: V) => sameValues(a, b) || (equal?.(a, b) ?? false);
  const snapshot = (source?: S): Draft<V> => {
    const values = read(source);
    return {
      initial: source === undefined ? undefined : values,
      start: values,
      values,
      version: source === undefined ? undefined : versionOf?.(source),
      rejected: false,
      outdated: undefined,
    };
  };
  const [draft, setDraft] = useState(() => snapshot(saved));
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const dirty = !same(draft.start, draft.values);
  let newer = false;
  if (saved !== undefined && draft.initial !== undefined) {
    if (versionOf) newer = versionOf(saved) > draft.version!;
    else {
      const current = read(saved);
      const caughtUp = same(draft.initial, current);
      newer = !caughtUp && !(draft.outdated && same(draft.outdated, current));
      if (caughtUp && draft.outdated) setDraft({ ...draft, outdated: undefined });
    }
  }
  if (newer && !dirty && !saving) setDraft(snapshot(saved));

  useUnsavedChanges(dirty, { inTab });

  const setValues = useCallback((update: (current: V) => V) => {
    setDraft((current) => ({ ...current, values: update(current.values) }));
  }, []);
  const set = useCallback(<K extends keyof V>(key: K, value: V[K]) => {
    setDraft((current) => ({ ...current, values: { ...current.values, [key]: value } }));
  }, []);
  /** Values the page fills in itself, such as the organization a new deal was started from. */
  const prefill = useCallback((change: (current: V) => V) => {
    setDraft((current) => ({
      ...current,
      start: change(current.start),
      values: change(current.values),
    }));
  }, []);

  /** Back to what is saved, with the newer version if there is one. */
  const reset = () => {
    setDraft(newer ? snapshot(saved) : { ...draft, values: draft.start, rejected: false });
    setErrors({});
  };
  return {
    initial: draft.initial,
    values: draft.values,
    version: draft.version,
    dirty,
    saving,
    /** Somebody else saved a newer version while there is text here. Never true during a save. */
    conflict: !saving && (newer || draft.rejected),
    errors,
    setErrors,
    set,
    setValues,
    prefill,
    reset,
    /** The server refused the save because of a newer version: a `conflict` until `reload`. */
    reject: () => setDraft((current) => ({ ...current, rejected: true })),
    /** Takes the newer version and drops what was typed. */
    reload: async () => {
      if (!onReload) return reset();
      const fresh = await onReload();
      setDraft(snapshot(fresh));
      setErrors({});
    },
    /**
     * Sends the draft. The server's answer, when `send` returns it, becomes the
     * saved version the draft goes on from; text typed meanwhile stays. Field
     * errors go to `errors`; the error itself is thrown for the caller to show.
     */
    save: async (send: (values: V) => Promise<S | void>) => {
      const sent = draft.values;
      setErrors({});
      setSaving(true);
      try {
        const answer = await send(sent);
        if (answer === undefined) return;
        setDraft((current) => {
          const next = snapshot(answer as S);
          return {
            ...next,
            values: same(sent, current.values) ? next.values : current.values,
            outdated: current.initial,
          };
        });
      } catch (error) {
        if (error instanceof ApiError && error.fields) setErrors(error.fields);
        throw error;
      } finally {
        setSaving(false);
      }
    },
  };
}

/** Says that somebody else saved a newer version, and offers to load it. */
export function DraftConflict({ onReload }: { onReload: () => Promise<unknown> }) {
  const t = useT(messages);
  const [pending, setPending] = useState(false);
  const reload = async () => {
    setPending(true);
    try {
      await onReload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        {t("conflict")}
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void reload()}>
          {t("reload")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * A dialog that holds an editor: closing it (Escape, a click outside, a
 * `DialogClose` button) asks first when there is unsaved text in it. Close it
 * with `open` after saving; that doesn't ask.
 */
export function DraftDialog(props: {
  open: boolean;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const t = useT(messages);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Dialog
        open={props.open}
        onOpenChange={(open) => {
          if (open) return;
          if (dirty) setAsking(true);
          else props.onClose();
        }}
      >
        <DialogContent className={props.className}>
          <UnsavedScope value={setDirty}>{props.children}</UnsavedScope>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("discardTitle")}
        description={t("discardText")}
        confirmLabel={t("discard")}
        destructive
        onConfirm={props.onClose}
      />
    </>
  );
}
