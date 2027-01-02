import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Button } from "@meldgrove/ui/button";
import { common } from "@/i18n/common";
import { useT } from "@/i18n";

/** Shown where a part of a page could not be loaded; the rest keeps working. */
function NotLoaded() {
  const t = useT(common);
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <p>{t("partNotLoaded")}</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
        {t("reloadPage")}
      </Button>
    </div>
  );
}

const Nothing = () => null;

type PropsOf<C> = C extends () => ReactNode ? object : C extends (props: infer P) => ReactNode ? P : never;

/**
 * A heavy part of a page in a JavaScript file of its own, loaded when it is
 * first shown, or earlier with `preload`:
 *
 *   const PipelineBars = lazyPart(() => import("./pipeline-bars"), "PipelineBars", { loading: <Skeleton /> });
 *
 * For whole pages use `lazyPage`. That one loads the browser page again when
 * the file is gone after an update; here it could cost typed text, so only
 * this part says that it is missing (`optional`: shows nothing).
 */
export function lazyPart<M, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
  options: { loading?: ReactNode; optional?: boolean } = {},
): ComponentType<PropsOf<M[K]>> & { preload: () => void } {
  type Part = ComponentType<PropsOf<M[K]>>;
  let loaded: Promise<{ default: Part }> | undefined;
  const get = () =>
    (loaded ??= load().then(
      (file) => ({ default: file[name] as Part }),
      () => {
        // A failed preload is tried again when the part is shown.
        loaded = undefined;
        return { default: (options.optional ? Nothing : NotLoaded) as Part };
      },
    ));
  const Loaded = lazy(get) as unknown as Part;
  const Part = (props: PropsOf<M[K]>) => (
    <Suspense fallback={options.loading ?? null}>
      <Loaded {...(props as PropsOf<M[K]> & object)} />
    </Suspense>
  );
  return Object.assign(Part, { preload: () => void get() });
}
