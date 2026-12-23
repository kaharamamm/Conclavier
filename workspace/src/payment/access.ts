// What an adapter is given where its AI is paid for with the person's API key
// (H8, D345), instead of their plan: which connection it is for, the key at
// the moment its program is started, and how much may still be spent now. The
// key is a Secret (auth/secret.mjs): it is revealed only into the environment
// of the AI's own program.

export interface KeyAccess {
  readonly id: string;
  key(): { reveal(): string } | null;
  // Dollars left under the person's caps, now.
  room(): number;
}

export const NO_KEY = (ai: string) => ({ code: "no_key", message: `There is no API key for ${ai} yet. Add it in Settings, Accounts & services.` });

// One adapter for each key, beside the one on the plan. When a key is changed
// or forgotten, what ran with it is ended, and the next adapter starts nothing
// before that end was seen: two programs never share the key's folder. Closing
// waits for what is still ending too. `after` tells the next one whether every
// earlier end was confirmed.
export function onePerKey<A extends { close(): Promise<unknown> }>(make: (access: KeyAccess, after: () => Promise<boolean>) => A) {
  const keyed = new Map<string, A>();
  let ending: Promise<boolean> = Promise.resolve(true);
  return {
    of(access: KeyAccess): A {
      let adapter = keyed.get(access.id);
      if (!adapter) {
        adapter = make(access, () => ending);
        keyed.set(access.id, adapter);
      }
      return adapter;
    },
    async drop(id: string): Promise<void> {
      const adapter = keyed.get(id);
      if (!adapter) return;
      keyed.delete(id);
      const before = ending;
      ending = adapter.close().then(async (ended) => (await before) && ended !== false, () => false);
      await ending;
    },
    async close(): Promise<void> {
      await Promise.allSettled([ending, ...[...keyed.values()].map((adapter) => adapter.close())]);
    },
  };
}

// Words of a program about to be kept or shown, without the key it was given.
export function withoutKey(access: KeyAccess | null, words: string): string {
  const value = access?.key()?.reveal() ?? "";
  return value.length < 6 ? words : words.split(value).join("[secret]");
}
