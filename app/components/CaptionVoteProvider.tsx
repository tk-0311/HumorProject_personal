'use client';

import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';

type VoteSnapshot = { likes: number; dislikes: number; vote: number; pending: boolean };

function createVoteStore() {
  const snapshots = new Map<string, VoteSnapshot>();
  const subscriptions = new Map<string, Set<() => void>>();

  return {
    read(id: string) {
      return snapshots.get(id);
    },
    write(id: string, snapshot: VoteSnapshot) {
      snapshots.set(id, snapshot);
      subscriptions.get(id)?.forEach(notify => notify());
    },
    subscribe(id: string, notify: () => void) {
      const listeners = subscriptions.get(id) ?? new Set<() => void>();
      subscriptions.set(id, listeners);
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) subscriptions.delete(id);
      };
    },
  };
}

const CaptionVoteContext = createContext<ReturnType<typeof createVoteStore> | null>(null);
const getServerSnapshot = () => undefined;

export default function CaptionVoteProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createVoteStore);
  return <CaptionVoteContext.Provider value={store}>{children}</CaptionVoteContext.Provider>;
}

export function useCaptionVote(id: string, initial: VoteSnapshot) {
  const shared = useContext(CaptionVoteContext);
  const [local] = useState(() => shared ?? createVoteStore());
  const store = shared ?? local;
  // Subscribe by caption ID so only copies of the affected card update.
  const subscribe = useCallback((notify: () => void) => store.subscribe(id, notify), [id, store]);
  const read = useCallback(() => store.read(id), [id, store]);
  const current = useSyncExternalStore(subscribe, read, getServerSnapshot) ?? initial;

  return {
    current,
    read: () => read() ?? initial,
    write: (snapshot: VoteSnapshot) => store.write(id, snapshot),
  };
}
