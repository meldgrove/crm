import { Link } from "@tanstack/react-router";
import { CheckCircle2, Circle } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import type { Onboarding } from "@crm/shared/api/users";
import { useMe, useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { usersMessages } from "../messages";

const steps = [
  ["branding", "/admin/settings"],
  ["email", "/admin/email-accounts"],
  ["teams", "/admin/teams"],
  ["staff", null],
  ["imports", "/admin/import-export"],
] as const;

export function SetupGuide({ setup, invite }: { setup: Onboarding; invite: () => void }) {
  const t = useT(usersMessages);
  const format = useFormatter();
  const superadmin = useMe().user.role === "superadmin";
  const count = steps.filter(([step]) => setup[step]).length;
  return (
    <details className="rounded-lg border p-4 text-sm" open={count < 3}>
      <summary className="cursor-pointer font-medium">
        {t("guide", { done: format.number(count), total: format.number(steps.length) })}
      </summary>
      <ol className="mt-3 grid gap-2">
        {steps.map(([step, to]) => {
          const Icon = setup[step] ? CheckCircle2 : Circle;
          const label = t(`step_${step}`);
          return (
            <li key={step} className="flex items-start gap-2">
              <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="sr-only">{t(setup[step] ? "stepDone" : "stepOpen")}</span>
              {step === "email" && !superadmin ? (
                t("askEmail")
              ) : to ? (
                <Link className="underline underline-offset-4" to={to}>
                  {label}
                </Link>
              ) : (
                <Button variant="link" className="h-auto whitespace-normal p-0 text-left" onClick={invite}>
                  {label}
                </Button>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
