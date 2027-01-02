import type { ReactNode } from "react";
import { lazyRouteComponent } from "@tanstack/react-router";

/** Loads its file when it is first shown, or earlier with `preload` (gone once loaded). */
type Lazy<P> = ((props: P) => ReactNode) & { preload?: () => Promise<void> | undefined };
type PropsOf<C> = C extends () => ReactNode ? object : C extends (props: infer P) => ReactNode ? P : never;

/**
 * A page (or another heavy component) in a JavaScript file of its own, loaded
 * when it is first needed. Route files import pages only through this, so that
 * opening the app doesn't download every page:
 *
 *   component: lazyPage(() => import("./contact-page"), "ContactPage"),
 *
 * The router loads the file before it shows the route, and already when the
 * person points at a link. After an update, when the old file is gone, the
 * page loads again once by itself.
 */
export function lazyPage<M, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): Lazy<PropsOf<M[K]>> {
  return lazyRouteComponent(load as () => Promise<Record<string, unknown>>, name) as unknown as Lazy<
    PropsOf<M[K]>
  >;
}

/**
 * For a route that passes its parameters on to a lazy page: the router loads
 * the page's file together with the route.
 *
 *   component: withPage(EmailsPage, () => <EmailsPage search={emailsRoute.useSearch()} />),
 */
export function withPage<P>(page: Lazy<P>, component: () => ReactNode): Lazy<object> {
  return Object.assign(component, { preload: () => page.preload?.() });
}
