import {
  type EngineConfig,
  type EngineState,
  type EvaluateOptions,
  type Evaluation,
  type ExplainOptions,
  evaluate,
  explain,
  type Prediction,
  predict,
  type RevealOptions,
  type SignalExplanation,
  shouldReveal,
} from 'oracular';
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { createIntentStore, type IntentStore, type IntentStoreOptions } from './store';

/**
 * What `useIntent` returns. Reads go to the store's current state, not to the rendered snapshot.
 * The functions keep their identity across renders, so a memo that should follow the state must
 * depend on `state`, not on them. In a server-rendered tree, render from `state` (or
 * `usePrediction`), which hydrates with what the server rendered; the functions read the state as
 * it is now, which may already be the loaded one.
 *
 * `shouldReveal`, `predict`, `explain` and `evaluate` are for handlers and effects. To render a
 * value, use `state`, `usePrediction` or `useIntentSelector`: the React Compiler caches a call
 * made while rendering on the function's identity, which never changes, and the component keeps
 * showing the first answer. The identity is stable on purpose: an effect that tracks an event
 * and then checks `shouldReveal`, with both in its dependencies, runs once.
 */
export interface UseIntent {
  /** The rendered snapshot: the state as of the last change, for display. */
  state: EngineState;
  /** The store behind the hook, for code outside React. */
  store: IntentStore;
  /** `observe` with the event stamped by the store's clock. */
  track(name: string, props?: Record<string, unknown>): void;
  /**
   * `shouldReveal` on the store's state as it is now. For handlers and effects; to render the
   * decision, use `useIntentSelector` with the core's `shouldReveal`.
   */
  shouldReveal(intent: string, opts?: RevealOptions): boolean;
  /** `shouldReveal` and `markRevealed` as one step: true when the reveal happened. */
  reveal(intent: string, opts?: RevealOptions): boolean;
  /**
   * `predict` on the store's state as it is now. For handlers and effects; to render the
   * prediction, use `usePrediction`.
   */
  predict(intent: string, opts?: RevealOptions): Prediction;
  /**
   * `explain` on the store's state as it is now. For handlers and effects; to render it, call
   * the core's `explain` on `state`.
   */
  explain(intent: string, opts?: ExplainOptions): SignalExplanation[];
  /**
   * `evaluate` on the store's state as it is now. For handlers and effects; to render it, call
   * the core's `evaluate` on `state`.
   */
  evaluate(intent: string, opts?: EvaluateOptions): Evaluation;
  /**
   * Ends the open episode now. For a sign-out that keeps the state (one that forgets the user
   * calls `store.clear()` instead); not for a tab or app going to the background.
   */
  endEpisode(): void;
}

function isStore(source: IntentStore | EngineConfig): source is IntentStore {
  return typeof (source as IntentStore).getState === 'function';
}

/**
 * Loads the store on mount and flushes its pending save on `pagehide`, when the page becomes
 * hidden, and on unmount; when the page comes back into view it takes in what other tabs wrote
 * to shared storage. Never ends an episode. Shared by `useIntent` and `IntentProvider`, and
 * safe to run more than once on one store: a load is shared, and a flush with nothing new writes
 * nothing. Where there is no page to listen to, it loads on mount and flushes on unmount.
 */
function useStoreLifecycle(store: IntentStore): void {
  useEffect(() => {
    void store.load();
    const flush = (): void => {
      void store.flush();
    };
    // A page has both and can listen to both. React Native has no `document`, and its `window`
    // is the global object, without events; a polyfill there may define either one as a plain
    // object. Each is listened to only if it can be, and the unmount flushes whatever exists.
    const page = listenable(typeof window === 'undefined' ? undefined : window);
    const doc = listenable(typeof document === 'undefined' ? undefined : document);
    const hidden = (): void => {
      if (doc?.visibilityState === 'hidden') flush();
      // Back in view: a no-op once loaded, except on storage shared with other tabs, where it
      // takes in what they wrote while this one could not hear them.
      else void store.load();
    };
    page?.addEventListener('pagehide', flush);
    doc?.addEventListener('visibilitychange', hidden);
    return () => {
      page?.removeEventListener('pagehide', flush);
      doc?.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, [store]);
}

/** `target` if events can be listened to on it; null when it is missing or a stub without them. */
function listenable<T extends EventTarget>(target: T | undefined): T | null {
  return target !== undefined &&
    typeof target.addEventListener === 'function' &&
    typeof target.removeEventListener === 'function'
    ? target
    : null;
}

/**
 * Binds a component to an intent store. Pass a store created once with `createIntentStore` to
 * share it across components (or put it in an `IntentProvider`), or pass a config to give this
 * component a store of its own, created on first render with `opts` and kept for the component's
 * life: a different config on a later render is ignored.
 *
 * On mount the hook loads the persisted state (operations made before the load resolves are
 * replayed onto it) and flushes the pending save on `pagehide`, when the page becomes hidden,
 * and on unmount. With `localStorageAdapter`, tabs that share the key keep each other's events
 * and reveals. Under server rendering, `state` hydrates with the fresh state the server
 * rendered and then shows the loaded one, so a store loaded before hydration is safe; the
 * function reads below go to the current state and belong in handlers, not in server-rendered
 * markup. It never ends an episode on those events: a short switch away is not a session
 * boundary. Set `episodeTimeout` in the config and idle gaps close episodes on their own. On
 * React Native neither page event exists; add `flushOnBackground(store, AppState)`.
 *
 * The component re-renders on every change to the state, including events no intent declares;
 * `usePrediction` and `useIntentSelector` re-render on less.
 *
 * @example
 * ```tsx
 * const store = createIntentStore(config, { persist: localStorageAdapter() });
 *
 * function Pricing() {
 *   const { track, reveal } = useIntent(store);
 *   return <button onClick={() => { track('pricing.viewed'); if (reveal('upgrade')) openOffer(); }} />;
 * }
 * ```
 */
export function useIntent(
  source: IntentStore | EngineConfig,
  opts?: IntentStoreOptions,
): UseIntent {
  const own = useRef<IntentStore | null>(null);
  if (!isStore(source) && own.current === null) own.current = createIntentStore(source, opts);
  const store = isStore(source) ? source : (own.current as IntentStore);

  // The server snapshot is the fresh state: what the server rendered, and what a client store
  // loaded before hydration must hydrate with before it shows the loaded state.
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getInitialState);
  useStoreLifecycle(store);

  const api = useMemo(
    () => ({
      store,
      track: (name: string, props?: Record<string, unknown>) => {
        store.track(name, props);
      },
      shouldReveal: (intent: string, o?: RevealOptions) =>
        shouldReveal(store.getState(), intent, store.now(), o),
      reveal: (intent: string, o?: RevealOptions) => store.reveal(intent, o),
      predict: (intent: string, o?: RevealOptions) =>
        predict(store.getState(), intent, store.now(), o),
      explain: (intent: string, o?: ExplainOptions) =>
        explain(store.getState(), intent, store.now(), o),
      evaluate: (intent: string, o?: EvaluateOptions) =>
        evaluate(store.getState(), intent, store.now(), o),
      endEpisode: () => {
        store.endEpisode();
      },
    }),
    [store],
  );

  return { state, ...api };
}

const IntentContext = createContext<IntentStore | null>(null);

export interface IntentProviderProps {
  store: IntentStore;
  children?: ReactNode;
}

/**
 * Makes one store available to every `useIntentContext()`, `useIntentStore()` and, through it,
 * `usePrediction` below it, and runs the store's lifecycle (load on mount, flush on page hide and
 * unmount) so a tree with no `useIntent` call still loads and saves.
 */
export function IntentProvider({ store, children }: IntentProviderProps) {
  useStoreLifecycle(store);
  return createElement(IntentContext.Provider, { value: store }, children);
}

function useContextStore(hook: string): IntentStore {
  const store = useContext(IntentContext);
  if (store === null) {
    throw new Error(`@oracular/react: ${hook} needs an <IntentProvider store={...}> above it`);
  }
  return store;
}

/** `useIntent` on the store of the nearest `IntentProvider`. */
export function useIntentContext(): UseIntent {
  return useIntent(useContextStore('useIntentContext'));
}

/**
 * The store of the nearest `IntentProvider`, without subscribing to it: for a component that only
 * tracks or reveals in handlers, or that passes the store to `usePrediction`.
 */
export function useIntentStore(): IntentStore {
  return useContextStore('useIntentStore');
}
