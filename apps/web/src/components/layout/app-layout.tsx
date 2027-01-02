import { pageEnabled } from "@/lib/modules";
import { appIcons } from "@/app-icons";
import { useApplications } from "@/hooks/use-switcher";
import { Link, Navigate, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { roleAtLeast, type Role } from "@crm/shared/roles";
import { AppFrame, type FrameLink, type NavGroup } from "@meldgrove/ui/app-frame";
import { UIProvider } from "@meldgrove/ui/i18n";
import { useMe } from "@/hooks/use-me";
import { useTheme } from "@/lib/theme";
import { authClient } from "@/lib/auth-client";
import { finishSignOut, verifyIdentity } from "@/lib/iam";
import { toast } from "sonner";
import { mayLeave } from "@/lib/unsaved";
import { UnsavedGuard } from "@/components/unsaved-guard";
import { LocaleContext, useT } from "@/i18n";
import { breadcrumbsFor, NAVIGATION, navMessages, recordOf, type NavKey } from "@/app/navigation";
import { useRecordName } from "@/app/record-names";
import { recordMessages } from "@/components/records/messages";
import { roleMessages } from "@/modules/admin/role-messages";
import { useSavedTheme } from "@/modules/account/api";
import { accountMessages } from "@/modules/account/messages";
import { TwoFactorRequirement } from "@/modules/account/two-factor-requirement";
import { NotificationBell } from "@/modules/notifications/notification-bell";
import { findRecords } from "@/modules/search/find";
import { AdminUpdateButton, AdminUpdates } from "@/modules/updates/updates";

/** The person's settings: the Preferences tab holds appearance and keyboard shortcuts. */
const SETTINGS_PATH = "/settings";
const SETTINGS_HREF = `${SETTINGS_PATH}?tab=preferences`;

/**
 * TanStack Router's link for the frame: every other prop goes on to the <a>.
 * Exact, so that the router marks only the page itself as current, not the
 * breadcrumb of its parent; the frame marks the sidebar item.
 */
const AppLink: FrameLink = ({ href, ...props }) => (
  <Link to={href} activeOptions={{ exact: true }} {...props} />
);

/** @meldgrove/ui's AppFrame with the CRM's navigation, search and header buttons. */
function Frame() {
  const me = useMe();
  const applications = useApplications();
  const t = useT(navMessages);
  const tAccount = useT(accountMessages);
  const tRecord = useT(recordMessages);
  const tRole = useT(roleMessages);
  const router = useRouter();
  const { pathname, href } = useRouterState({ select: (state) => state.location });
  const [theme, setTheme] = useSavedTheme();

  // Each group and item from its role up; the server checks access too.
  const visible = (entry: { minRole?: Role }) => !entry.minRole || roleAtLeast(me.user.role, entry.minRole);
  const groups = NAVIGATION.filter(visible).map((group) => ({
    ...group,
    items: group.items.filter((item) => visible(item) && pageEnabled(me, item.to)),
  }));
  const itemLabel = (key: NavKey) =>
    t(key === "emailAccounts" && me.user.role !== "superadmin" ? "suppressions" : key);
  const nav: NavGroup[] = groups.map((group) => ({
    admin: group.admin,
    label: group.key ? t(group.key) : undefined,
    items: group.items.map((item) => ({
      label: itemLabel(item.key),
      href: item.to,
      shortcut: item.shortcut,
    })),
  }));
  const crumbItems = groups.flatMap((group) =>
    group.items.map((item) => ({
      label: itemLabel(item.key),
      href: item.to,
      newLabel: item.newKey ? t(item.newKey) : undefined,
    })),
  );
  const recordName = useRecordName(recordOf(pathname, crumbItems), t("noSubject"));
  const breadcrumbs = breadcrumbsFor(pathname, {
    items: crumbItems,
    label: t,
    settings: { href: SETTINGS_PATH, label: tAccount("title") },
    recordName,
  });

  useEffect(() => {
    const verify = () => {
      toast.info(tAccount("freshLogin"), {
        id: "crm:verify",
        duration: Infinity,
        action: { label: tAccount("verify"), onClick: verifyIdentity },
      });
    };
    window.addEventListener("crm:verify", verify);
    return () => window.removeEventListener("crm:verify", verify);
  }, [tAccount]);

  const signOut = async () => {
    if (!(await mayLeave())) return;
    const result = await authClient.signOut({ disableRedirect: true }).catch(() => null);
    if (!result?.data) {
      toast.error(tAccount("signOutFailed"));
      return;
    }
    finishSignOut(result.data.url, !!me.security.oidc);
  };

  return (
    <AppFrame
      applications={applications}
      app={{ name: "CRM", icon: appIcons.crm }}
      nav={nav}
      pathname={href}
      link={AppLink}
      navigate={(href) => void router.navigate({ href })}
      user={{ name: me.user.name, email: me.user.email, detail: tRole(me.user.role), image: me.user.image }}
      theme={theme}
      onThemeChange={setTheme}
      settingsHref={SETTINGS_HREF}
      onSignOut={() => void signOut()}
      breadcrumbs={breadcrumbs}
      headerEnd={
        <>
          <AdminUpdateButton />
          <NotificationBell />
        </>
      }
      // Every role searches: the server leaves out what the person may not see.
      search={{ find: (query, signal) => findRecords(query, signal, (type) => tRecord(`entity_${type}`)) }}
    >
      {pageEnabled(me, pathname) ? <Outlet /> : <Navigate to="/" replace />}
      <TwoFactorRequirement />
      <UnsavedGuard />
    </AppFrame>
  );
}

/**
 * The signed-in application: the frame in the person's language (their
 * stored preference, for the frame's own texts too) and theme.
 */
export function AppLayout() {
  const me = useMe();
  const { setTheme } = useTheme();
  useEffect(() => setTheme(me.preferences.theme), [me.preferences.theme, setTheme]);
  useEffect(() => {
    document.documentElement.lang = me.preferences.locale;
    document.title = me.organization.name;
  }, [me.preferences.locale, me.organization.name]);

  return (
    <LocaleContext.Provider value={me.preferences.locale}>
      <UIProvider locale={me.preferences.locale}>
        <AdminUpdates>
          <Frame />
        </AdminUpdates>
      </UIProvider>
    </LocaleContext.Provider>
  );
}
