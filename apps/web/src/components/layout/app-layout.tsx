import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { ChevronsUpDown, LogOut, UserCog } from "lucide-react";
import { roleAtLeast } from "@crm/shared/roles";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@meldgrove/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@meldgrove/ui/avatar";
import { Separator } from "@meldgrove/ui/separator";
import { TooltipProvider } from "@meldgrove/ui/tooltip";
import { UIProvider } from "@meldgrove/ui/i18n";
import { useMe } from "@/hooks/use-me";
import { useTheme } from "@/lib/theme";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query";
import { LocaleContext, defineMessages, useT } from "@/i18n";
import { NAVIGATION, navMessages } from "@/app/navigation";
import { CommandMenu } from "@/modules/search/command-menu";
import { NotificationBell } from "@/modules/notifications/notification-bell";
import { AdminUpdateButton, AdminUpdates } from "@/modules/updates/updates";
import { TwoFactorRequirement } from "@/modules/account/two-factor-requirement";

const messages = defineMessages({
  en: { account: "Account settings", signOut: "Sign out", skip: "Skip to content" },
  de: { account: "Kontoeinstellungen", signOut: "Abmelden", skip: "Zum Inhalt springen" },
});

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

function AppSidebar() {
  const me = useMe();
  const t = useT(navMessages);
  const m = useT(messages);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const isActive = (to: string) =>
    to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);

  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    window.location.assign("/login");
  };

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/">
                <div className="bg-primary text-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg text-sm font-bold">
                  {initials(me.organization.name) || "C"}
                </div>
                <span className="truncate font-semibold">{me.organization.name}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {NAVIGATION.filter((group) => !group.minRole || roleAtLeast(me.user.role, group.minRole)).map(
          (group) => (
            <SidebarGroup key={group.key}>
              <SidebarGroupLabel>{t(group.key)}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items
                    .filter((item) => !item.minRole || roleAtLeast(me.user.role, item.minRole))
                    .map((item) => (
                      <SidebarMenuItem key={item.key}>
                        <SidebarMenuButton asChild isActive={isActive(item.to)} tooltip={t(item.key)}>
                          <Link to={item.to}>
                            <item.icon />
                            <span>{t(item.key)}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ),
        )}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg">
                  <Avatar className="size-8 rounded-lg">
                    <AvatarFallback className="rounded-lg">{initials(me.user.name)}</AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{me.user.name}</span>
                    <span className="text-muted-foreground truncate text-xs">{me.user.email}</span>
                  </div>
                  <ChevronsUpDown className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-56">
                <DropdownMenuLabel className="font-normal">
                  <div className="text-sm font-medium">{me.user.name}</div>
                  <div className="text-muted-foreground text-xs">{me.user.email}</div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link to="/settings">
                    <UserCog />
                    {m("account")}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void signOut()}>
                  <LogOut />
                  {m("signOut")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** The signed-in application frame: sidebar, header with search, and the page. */
export function AppLayout() {
  const me = useMe();
  const { setTheme } = useTheme();
  const m = useT(messages);
  useEffect(() => setTheme(me.preferences.theme), [me.preferences.theme, setTheme]);
  useEffect(() => {
    document.documentElement.lang = me.preferences.locale;
    document.title = me.organization.name;
  }, [me.preferences.locale, me.organization.name]);

  return (
    <LocaleContext.Provider value={me.preferences.locale}>
      <UIProvider locale={me.preferences.locale}>
        <AdminUpdates>
          <TooltipProvider delayDuration={300}>
            <SidebarProvider>
              <a
                href="#main"
                className="bg-background sr-only z-50 rounded-md px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
              >
                {m("skip")}
              </a>
              <AppSidebar />
              <SidebarInset className="min-w-0">
                <header className="bg-background/95 sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b px-4 backdrop-blur">
                  <SidebarTrigger className="-ml-1" />
                  <Separator orientation="vertical" className="mr-2 h-4" />
                  <div className="flex flex-1 justify-center">
                    <CommandMenu />
                  </div>
                  <AdminUpdateButton />
                  <NotificationBell />
                </header>
                <main id="main" className="flex-1">
                  <Outlet />
                </main>
                <TwoFactorRequirement />
              </SidebarInset>
            </SidebarProvider>
          </TooltipProvider>
        </AdminUpdates>
      </UIProvider>
    </LocaleContext.Provider>
  );
}
