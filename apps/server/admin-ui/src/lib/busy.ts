// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Work the admin is waiting on, such as a plugin importing a file. Anything
 * can start a piece of work and must end it; the global loader in the shell
 * (`components/ui/GlobalLoader`) shows while at least one is running, with the
 * label of the newest one that has a label.
 *
 * ```ts
 * const done = startBusy("Importing companies…");
 * try { await work(); } finally { done(); }
 * ```
 */

export interface BusyState {
  active: boolean;
  /** The label of the newest running work that has one; "" otherwise. */
  label: string;
}

interface Work {
  id: number;
  label: string;
}

const IDLE: BusyState = { active: false, label: "" };
let running: Work[] = [];
let snapshot: BusyState = IDLE;
let nextId = 0;
const listeners = new Set<() => void>();

function publish(): void {
  const labelled = [...running].reverse().find((work) => work.label);
  snapshot = running.length ? { active: true, label: labelled?.label ?? "" } : IDLE;
  for (const listener of listeners) listener();
}

/** Start a piece of work. Call the returned function once it is over; calling it again does nothing. */
export function startBusy(label = ""): () => void {
  nextId += 1;
  const id = nextId;
  running = [...running, { id, label: label.trim().slice(0, 120) }];
  publish();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    running = running.filter((work) => work.id !== id);
    publish();
  };
}

export function busyState(): BusyState {
  return snapshot;
}

export function subscribeBusy(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The admin's busy state, for components that show it. */
export function useBusy(): BusyState {
  return useSyncExternalStore(subscribeBusy, busyState, () => IDLE);
}

/**
 * Busy reports from one plugin frame. Each report replaces the frame's
 * previous one (so a new label is a new report), `false` ends it, and the
 * frame's work ends when it unmounts or reloads, so a frame that never says
 * it is done cannot leave the loader running.
 */
export function useFrameBusy(): (busy: boolean, label?: string) => void {
  const done = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      done.current?.();
      done.current = null;
    },
    [],
  );
  return useCallback((busy: boolean, label = "") => {
    done.current?.();
    done.current = busy ? startBusy(label) : null;
  }, []);
}

/** End every piece of work. For tests. */
export function resetBusy(): void {
  running = [];
  publish();
}
