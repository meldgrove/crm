import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, type ShouldBlockFn } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import type { Me } from "@crm/shared/api/me";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@meldgrove/ui/alert-dialog";
import { Button } from "@meldgrove/ui/button";
import { meQuery, useMe } from "@/hooks/use-me";
import { defineMessages, useT } from "@/i18n";
import { apiUrl } from "@/lib/api";
import {
  discardUnsavedChanges,
  hasUnsavedChanges,
  hasUnsavedTab,
  resumeSession,
  useUnsavedState,
} from "@/lib/unsaved";

const messages = defineMessages({
  en: {
    leaveTitle: "Leave without saving?",
    leaveText: "What you typed here is not saved yet. It is lost when you leave.",
    stay: "Stay",
    leave: "Leave without saving",
    endedTitle: "Your session ended",
    endedText:
      "What you typed is still on this page, but it is not saved. Sign in again in a new tab, then come back here and continue.",
    signIn: "Sign in (new tab)",
    continue: "Continue",
    notYet: "You are not signed in yet.",
    unreachable: "The server can't be reached. Try again in a moment.",
  },
  de: {
    leaveTitle: "Ohne Speichern verlassen?",
    leaveText: "Deine Eingaben sind noch nicht gespeichert. Sie gehen verloren, wenn du die Seite verlässt.",
    stay: "Bleiben",
    leave: "Ohne Speichern verlassen",
    endedTitle: "Deine Sitzung ist beendet",
    endedText:
      "Deine Eingaben stehen noch auf dieser Seite, sind aber nicht gespeichert. Melde dich in einem neuen Tab wieder an, komm dann hierher zurück und mach weiter.",
    signIn: "Anmelden (neuer Tab)",
    continue: "Weiter",
    notYet: "Du bist noch nicht angemeldet.",
    unreachable: "Der Server ist nicht erreichbar. Versuche es gleich noch einmal.",
  },
});

/** Other pages always; the same page only when its tab changes and a form sits in one. */
const losesText: ShouldBlockFn = ({ current, next }) => {
  if (current.pathname !== next.pathname) return hasUnsavedChanges();
  const tab = (search: unknown) => (search as { tab?: string }).tab;
  return tab(current.search) !== tab(next.search) && hasUnsavedTab();
};

/** Makes everything but the dialog unreachable: for the mouse, the keyboard and screen readers. */
function coverPage(dialog: HTMLElement | null) {
  if (!dialog) return;
  const covered: HTMLElement[] = [];
  for (let node = dialog; node.parentElement && node !== document.body; node = node.parentElement) {
    for (const other of node.parentElement.children) {
      if (other === node || !(other instanceof HTMLElement) || other.hasAttribute("inert")) continue;
      other.setAttribute("inert", "");
      covered.push(other);
    }
  }
  return () => covered.forEach((element) => element.removeAttribute("inert"));
}

/** Loads the page again for whoever is signed in now; nothing typed or read here stays. */
function useStartOver() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    discardUnsavedChanges();
    queryClient.clear();
    window.location.reload();
  }, [queryClient]);
}

function SessionEndedDialog({ personId, leave }: { personId: string; leave: () => void }) {
  const t = useT(messages);
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<"notYet" | "unreachable" | null>(null);

  /** Goes on when the same person is signed in again. Nobody else may see this page. */
  const check = useCallback(
    async (asked: boolean) => {
      let me: Me;
      try {
        // Not through `api`: a 401 is an expected answer here.
        const response = await fetch(apiUrl("/me"), {
          credentials: "same-origin",
          headers: { accept: "application/json" },
        });
        if (!response.ok) {
          if (asked) setNotice(response.status === 401 ? "notYet" : "unreachable");
          return;
        }
        me = (await response.json()) as Me;
      } catch {
        if (asked) setNotice("unreachable");
        return;
      }
      if (me.user.id !== personId) {
        leave();
        return;
      }
      queryClient.setQueryData(meQuery.queryKey, me);
      resumeSession();
      void queryClient.invalidateQueries();
    },
    [queryClient, personId, leave],
  );

  // Coming back from the tab with the sign-in page.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") void check(false);
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [check]);

  return (
    <AlertDialog open>
      <AlertDialogContent ref={coverPage}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("endedTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("endedText")}</AlertDialogDescription>
        </AlertDialogHeader>
        <p role="status" className="text-destructive text-sm empty:hidden">
          {notice ? t(notice) : null}
        </p>
        <AlertDialogFooter>
          <Button type="button" variant="ghost" onClick={leave}>
            {t("leave")}
          </Button>
          <Button type="button" variant="outline" onClick={() => void check(true)}>
            {t("continue")}
          </Button>
          <Button asChild>
            <a href="/login" target="_blank" rel="noopener">
              <ExternalLink />
              {t("signIn")}
            </a>
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Part of the app's frame: asks before unsaved text is lost (see
 * `useUnsavedChanges`), and keeps the page when the session ended meanwhile.
 */
export function UnsavedGuard() {
  const t = useT(messages);
  const { entries, answer, sessionEnded } = useUnsavedState();
  const signedIn = useMe().user.id;
  // Whose page this is. The app reads `/me` again by itself, and then it can be somebody else who
  // signed in in another tab: they never go on with this page.
  const [personId] = useState(signedIn);
  const startOver = useStartOver();
  useEffect(() => {
    if (signedIn !== personId) startOver();
  }, [signedIn, personId, startOver]);
  const navigation = useBlocker({
    shouldBlockFn: losesText,
    enableBeforeUnload: hasUnsavedChanges,
    disabled: entries.size === 0,
    withResolver: true,
  });
  const stay = () => (answer ? answer(false) : navigation.reset?.());
  const leave = () => (answer ? answer(true) : navigation.proceed?.());

  if (sessionEnded) return <SessionEndedDialog personId={personId} leave={startOver} />;
  return (
    <AlertDialog
      open={answer !== null || navigation.status === "blocked"}
      onOpenChange={(open) => !open && stay()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("leaveTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("leaveText")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="outline" onClick={stay}>
            {t("stay")}
          </Button>
          <Button type="button" variant="destructive" onClick={leave}>
            {t("leave")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
