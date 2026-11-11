import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { History, MoreHorizontal, Pause, Pencil, Play, RefreshCw, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Webhook, WebhookWithSecret } from "@crm/shared/api/webhooks";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useDeleteWebhook, useEnableWebhook, useRotateSecret, useSendTest, useUpdateWebhook } from "../api";
import { messages } from "../messages";
import { SecretDialog, WebhookDialog } from "./webhook-dialog";

/** Sends a test event and reports the result. */
export function useTestAction() {
  const t = useT(messages);
  const send = useSendTest();
  const run = async (webhook: Webhook) => {
    try {
      const delivery = await send.mutateAsync(webhook.id);
      if (delivery.status === "succeeded") {
        toast.success(t("testSucceeded", { status: delivery.responseStatus ?? 200 }));
      } else {
        toast.error(t("testFailed", { error: delivery.lastError ?? "" }));
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return { run, pending: send.isPending };
}

/**
 * Everything one can do with a webhook, as a menu: deliveries, edit, test,
 * pause/resume/enable, rotate the secret, delete.
 */
export function WebhookActions(props: {
  webhook: Webhook;
  showDeliveries?: boolean;
  onDeleted?: () => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const { webhook } = props;
  const test = useTestAction();
  const update = useUpdateWebhook();
  const enable = useEnableWebhook();
  const rotate = useRotateSecret();
  const remove = useDeleteWebhook();
  const [editing, setEditing] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [secret, setSecret] = useState<WebhookWithSecret | null>(null);

  const report = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={t("actionsFor", { name: webhook.name })}>
            {test.pending ? <Spinner /> : <MoreHorizontal />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {props.showDeliveries ? (
            <DropdownMenuItem asChild>
              <Link to="/admin/webhooks/$id" params={{ id: webhook.id }}>
                <History />
                {t("viewDeliveries")}
              </Link>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <Pencil />
            {t("edit")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={test.pending} onSelect={() => void test.run(webhook)}>
            <Send />
            {t("sendTest")}
          </DropdownMenuItem>
          {webhook.status === "active" ? (
            <DropdownMenuItem
              onSelect={() =>
                void report(() => update.mutateAsync({ id: webhook.id, isActive: false }), t("paused")).catch(
                  () => undefined,
                )
              }
            >
              <Pause />
              {t("pause")}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              onSelect={() =>
                void report(
                  () => enable.mutateAsync(webhook.id),
                  webhook.status === "disabled" ? t("enabled") : t("resumed"),
                ).catch(() => undefined)
              }
            >
              <Play />
              {webhook.status === "disabled" ? t("enable") : t("resume")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setConfirmRotate(true)}>
            <RefreshCw />
            {t("rotate")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
            <Trash2 />
            {tc("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <WebhookDialog open={editing} webhook={webhook} onOpenChange={setEditing} />
      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("rotateTitle", { name: webhook.name })}
        description={t("rotateText")}
        confirmLabel={t("rotate")}
        destructive
        onConfirm={async () => {
          try {
            setSecret(await rotate.mutateAsync(webhook.id));
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("deleteTitle", { name: webhook.name })}
        description={t("deleteText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={() =>
          report(() => remove.mutateAsync(webhook.id), t("deleted")).then(() => props.onDeleted?.())
        }
      />
    </>
  );
}
