import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

/**
 * Unsaved text: forms report it with `useUnsavedChanges`, and `UnsavedGuard`
 * (components/unsaved-guard.tsx) asks before it would be lost. Only the fact
 * that there is some is kept here, never the text, and nothing goes to the
 * browser's storage.
 */

type Entry = { inTab: boolean };
type State = {
  entries: ReadonlyMap<symbol, Entry>;
  /** The session ended while text was unsaved: the page waits for a new sign-in. */
  sessionEnded: boolean;
  /** Answers a question asked by `mayLeave`. */
  answer: ((leave: boolean) => void) | null;
};

let state: State = { entries: new Map(), sessionEnded: false, answer: null };
const listeners = new Set<() => void>();

function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUnsavedState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

/** Around an editor that can be closed without navigating: told whether there is unsaved text in it. */
export const UnsavedScope = createContext<((dirty: boolean) => void) | null>(null);

/**
 * Asks before the text of this component is lost: on navigation, when the tab
 * closes, and when the session ends. `inTab`: the component sits in a tab of a
 * record page (`?tab=`) and goes away with it. After saving, navigate with
 * `ignoreBlocker: true`.
 */
export function useUnsavedChanges(dirty: boolean, { inTab = false }: { inTab?: boolean } = {}) {
  const report = useContext(UnsavedScope);
  useEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    update({ entries: new Map(state.entries).set(key, { inTab }) });
    report?.(true);
    return () => {
      report?.(false);
      const entries = new Map(state.entries);
      entries.delete(key);
      update({ entries });
    };
  }, [dirty, inTab, report]);
}

export function hasUnsavedChanges(): boolean {
  return state.entries.size > 0;
}

/** Whether going to another tab of the same page would lose text. */
export function hasUnsavedTab(): boolean {
  return [...state.entries.values()].some((entry) => entry.inTab);
}

/** The person chose to leave: nothing may ask again. */
export function discardUnsavedChanges() {
  update({ entries: new Map() });
}

/** Asks when there is unsaved text; for leaving other than by navigation, such as signing out. */
export function mayLeave(): Promise<boolean> {
  if (!hasUnsavedChanges()) return Promise.resolve(true);
  return new Promise((resolve) => {
    update({
      answer: (leave) => {
        update({ answer: null });
        if (leave) discardUnsavedChanges();
        resolve(leave);
      },
    });
  });
}

/**
 * The server answered 401. With unsaved text the page stays, covered by a
 * dialog, and this returns true; otherwise the caller opens the sign-in page.
 */
export function holdEndedSession(): boolean {
  if (!state.sessionEnded && hasUnsavedChanges()) update({ sessionEnded: true });
  return state.sessionEnded;
}

export function resumeSession() {
  update({ sessionEnded: false });
}

/** Whether two sets of form values are the same; an unclear number (NaN) differs from an empty one. */
export function sameValues(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_key, item: unknown) => (Number.isNaN(item) ? "NaN" : item));
  return text(a) === text(b);
}
