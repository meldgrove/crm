import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Page } from "@meldgrove/ui/page";
import {
  switchRequest,
  switchCommand,
  type SwitchCommand,
  type SwitchResult,
} from "@crm/shared/api/switcher";
import { useMe } from "@/hooks/use-me";
import { useSwitcher } from "@/hooks/use-switcher";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { messages } from "./messages";

const post = (input: SwitchCommand) => api.post<SwitchResult>("/switcher", input);
const settings = "/settings?tab=security";
export function AppLinksCard() {
  const t = useT(messages);
  const query = useSwitcher();
  const client = useQueryClient();
  const action = useMutation({
    mutationFn: post,
    gcTime: 0,
    retry: false,
    onSuccess: (result) => {
      if (result.redirect) window.location.assign(result.redirect);
      else void client.invalidateQueries({ queryKey: ["app-switch"] });
    },
  });
  if (!query.isSuccess || !query.data.configured) return null;
  const { connected, sharing, target } = query.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {connected ? <p>{t(target ? "available" : "absent")}</p> : null}
        {sharing ? <p>{t("sharing")}</p> : null}
        {action.isError ? <p role="alert">{t("failed")}</p> : null}
        <div className="flex flex-wrap gap-2">
          {!target ? (
            <Button disabled={action.isPending} onClick={() => action.mutate({ action: "start" })}>
              {t("connect")}
            </Button>
          ) : null}
          {connected || sharing ? (
            <Button
              variant="outline"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "disconnect" })}
            >
              {t("disconnect")}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

type Review = { state: string; challenge: string; approval: string; origin: string };
export function SwitchPage() {
  const me = useMe().user;
  const t = useT(messages);
  const started = useRef(false);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = new URL(window.location.href);
    // A one-time code is received as a fragment. Strip it immediately.
    if (url.hash) {
      const command = switchCommand.safeParse({
        ...Object.fromEntries(new URLSearchParams(url.hash.slice(1))),
        action: "finish",
      });
      window.history.replaceState(window.history.state, "", url.pathname);
      if (!command.success) {
        setError(true);
        return;
      }
      void post(command.data).then(
        () => window.location.replace(settings),
        () => setError(true),
      );
      return;
    }
    const input = switchRequest.safeParse(Object.fromEntries(url.searchParams));
    if (!input.success) {
      setError(true);
      return;
    }
    void post({ action: "review", ...input.data }).then(
      ({ approval, origin }) => {
        if (approval && origin) setReview({ ...input.data, approval, origin });
        else setError(true);
      },
      () => setError(true),
    );
  }, []);
  const decide = async (allow: boolean) => {
    if (!review || busy) return;
    setBusy(true);
    const { state, challenge, approval } = review;
    try {
      const { redirect } = await post({ action: "decide", state, challenge, approval, allow });
      if (redirect) window.location.replace(redirect);
      else setError(true);
    } catch {
      setError(true);
    }
  };
  return (
    <Page className="max-w-2xl">
      <Card>
        <CardHeader>
          <CardTitle>{t(review && !error ? "consent" : "title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
          {error ? (
            <>
              <p role="alert">{t("failed")}</p>
              <Button variant="outline" onClick={() => window.location.replace(settings)}>
                {t("back")}
              </Button>
            </>
          ) : review ? (
            <>
              <p>{t("account", { name: me.name || me.email })}</p>
              <p>{t("details", { origin: review.origin })}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={busy} onClick={() => void decide(false)}>
                  {t("deny")}
                </Button>
                <Button disabled={busy} onClick={() => void decide(true)}>
                  {t("allow")}
                </Button>
              </div>
            </>
          ) : (
            <p role="status">{t("loading")}</p>
          )}
        </CardContent>
      </Card>
    </Page>
  );
}
