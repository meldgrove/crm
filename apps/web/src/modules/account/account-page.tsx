import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { accountMessages, securityMessages } from "./messages";
import { ProfileForm } from "./components/profile-form";
import { PreferencesForm } from "./components/preferences-form";
import { PasswordForm } from "./components/password-form";
import { TwoFactorSection } from "./components/two-factor-section";
import { PasskeysSection } from "./components/passkeys-section";
import { SessionsSection } from "./components/sessions-section";

export const ACCOUNT_TABS = ["profile", "preferences", "security"] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];

function Section(props: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        {props.description ? <CardDescription>{props.description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  );
}

function SecurityTab() {
  const t = useT(securityMessages);
  const me = useMe();
  return (
    <div className="grid gap-6">
      <Section title={t("password")} description={me.security.hasPassword ? t("passwordText") : undefined}>
        {me.security.hasPassword ? (
          <PasswordForm />
        ) : (
          <p className="text-muted-foreground text-sm">{t("ssoOnly")}</p>
        )}
      </Section>
      <Section title={t("twoFactor")}>
        <TwoFactorSection />
      </Section>
      <Section title={t("passkeys")} description={t("passkeysText")}>
        <PasskeysSection />
      </Section>
      <Section title={t("sessions")} description={t("sessionsText")}>
        <SessionsSection />
      </Section>
    </div>
  );
}

/** Account settings of the signed-in person (every role). */
export function AccountPage(props: { tab: AccountTab }) {
  const t = useT(accountMessages);
  const navigate = useNavigate();
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("title")} description={t("description")} />
      <Tabs
        value={props.tab}
        onValueChange={(tab) =>
          void navigate({
            to: "/settings",
            search: { tab: tab === "profile" ? undefined : tab },
            replace: true,
          })
        }
      >
        <TabsList>
          <TabsTrigger value="profile">{t("profile")}</TabsTrigger>
          <TabsTrigger value="preferences">{t("preferences")}</TabsTrigger>
          <TabsTrigger value="security">{t("security")}</TabsTrigger>
        </TabsList>
        <TabsContent value="profile" className="mt-4">
          <Section title={t("profile")}>
            <ProfileForm />
          </Section>
        </TabsContent>
        <TabsContent value="preferences" className="mt-4">
          <Section title={t("preferences")}>
            <PreferencesForm />
          </Section>
        </TabsContent>
        <TabsContent value="security" className="mt-4">
          <SecurityTab />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
