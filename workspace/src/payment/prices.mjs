// What an answer paid for with an API key costs (H8, D345), where the AI's own
// program does not say: worked out from the tokens it reported, at the
// provider's listed prices. Always "about": a price changes, a provider
// rounds, and a search or a cached prefix is counted its own way.
//
// Prices are in US dollars for a million tokens, read on the date below from
//   https://developers.openai.com/api/docs/pricing.md
//   https://ai.google.dev/gemini-api/docs/pricing
//   https://platform.claude.com/docs/en/about-claude/pricing
// Where a price has two forms, the dearer one is used, so that a cap is
// reached early rather than late:
//   - input that is not cached is counted at the price of writing it to the
//     cache, where the provider has one;
//   - Gemini's Flash models are counted at the price they have from
//     1 January 2027 on.
// A model that is not in the list is counted at the dearest one listed for
// its provider.

export const PRICES_READ = "2026-12-21";

const M = 1_000_000;
const price = (input, output, cached, long = null) => Object.freeze({ input, output, cached, long });
const long = (over, input, output, cached) => Object.freeze({ over, input, output, cached });

export const PRICES = Object.freeze({
  openai: Object.freeze({
    "gpt-6.3-astra": price(10, 40, 0.4, long(272_000, 20, 60, 0.8)),
    "gpt-6.2-astra": price(10, 40, 0.4, long(272_000, 20, 60, 0.8)),
    "gpt-6-astra": price(12.5, 50, 1, long(272_000, 25, 75, 2)),
    "gpt-6.2-sol": price(2.5, 10, 0.1, long(272_000, 5, 15, 0.2)),
    "gpt-6.1-sol": price(2.5, 10, 0.1, long(272_000, 5, 15, 0.2)),
    "gpt-6-sol": price(2.5, 10, 0.2, long(272_000, 5, 15, 0.4)),
    "gpt-6.1-terra": price(1.25, 5, 0.05, long(272_000, 2.5, 7.5, 0.1)),
    "gpt-6-luna": price(0.125, 0.5, 0.01, long(272_000, 0.25, 0.75, 0.02)),
    "gpt-5.6-sol": price(6.25, 30, 0.5, long(272_000, 12.5, 45, 1)),
    "gpt-5.6-terra": price(2.5, 12, 0.2, long(272_000, 5, 18, 0.4)),
    "gpt-5.6-luna": price(0.25, 1.2, 0.02, long(272_000, 0.5, 1.8, 0.04)),
    "gpt-5.5": price(5, 30, 0.5, long(272_000, 10, 45, 1)),
  }),
  google: Object.freeze({
    "gemini-4-carbon": price(4, 20, 0.2),
    "gemini-4-neon": price(3, 15, 0.15),
    "gemini-4-hydrogen": price(1.5, 7.5, 0.075),
    "gemini-helium": price(1.5, 7.5, 0.075),
    "gemini-3.8-flash": price(1.5, 7.5, 0.15),
    "gemini-3.7-flash": price(1.5, 7.5, 0.15),
    "gemini-3.6-flash": price(1.5, 7.5, 0.15),
    "gemini-3.1-pro": price(2, 12, 0.2, long(200_000, 4, 18, 0.4)),
  }),
  anthropic: Object.freeze({
    "claude-fable-5-2": price(16, 40, 0.2),
    "claude-fable-5-1": price(20, 50, 0.25),
    "claude-fable-5": price(20, 50, 1),
    "claude-opus-5-5": price(8, 20, 0.2),
    "claude-opus-5": price(10, 25, 0.5),
    "claude-sonnet-5-5": price(4, 10, 0.1),
    "claude-sonnet-5": price(4, 10, 0.2),
    "claude-haiku-5-5": price(0.2, 0.5, 0.01, long(100_000, 1, 2.5, 0.05)),
  }),
});

// One search on the web that a provider bills on its own.
export const SEARCH = Object.freeze({ openai: 0.01, google: 0.014, anthropic: 0.01 });

const dearest = (list) => Object.values(list).reduce((most, one) => (one.output > most.output || (one.output === most.output && one.input > most.input) ? one : most));

// The price of a model, and whether it is listed. A dated name
// ("claude-haiku-5-5-20260901") is the model it begins with.
export function priceOf(maker, model) {
  const list = PRICES[maker];
  if (!list) throw new Error(`No prices are kept for ${maker}.`);
  const name = String(model ?? "").trim().toLowerCase();
  if (Object.hasOwn(list, name)) return { price: list[name], listed: true };
  const known = Object.keys(list).filter((one) => name.startsWith(`${one}-`)).sort((a, b) => b.length - a.length)[0];
  return known ? { price: list[known], listed: true } : { price: dearest(list), listed: false };
}

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

// What one call of a model cost, about, in dollars. `input` is everything it
// was given, `cached` the part of that which came from the cache.
export function costOf(maker, model, { input = 0, output = 0, cached = 0 } = {}) {
  const { price: base } = priceOf(maker, model);
  const all = count(input);
  const at = base.long && all > base.long.over ? base.long : base;
  const held = Math.min(count(cached), all);
  return ((all - held) * at.input + held * at.cached + count(output) * at.output) / M;
}

// Where nothing was reported (an answer that was cut off): from the length of
// the text, at four characters a token.
export const costOfText = (maker, model, { inputChars = 0, outputChars = 0 } = {}) => costOf(maker, model, { input: Math.ceil(count(inputChars) / 4), output: Math.ceil(count(outputChars) / 4) });

export const MAKER = Object.freeze({ "claude-code": "anthropic", "codex-chat": "openai", antigravity: "google" });

// What one answer has cost so far, about, from the totals its program reports
// as it goes. Each step from one total to the next is priced as one call, so
// that a long conversation's price applies to a call that was that long.
export function runningCost(maker, model) {
  let before = { input: 0, output: 0, cached: 0 };
  let usd = 0;
  return {
    upTo(total) {
      const at = { input: count(total.input), output: count(total.output), cached: count(total.cached) };
      // A count that began again is counted from its beginning.
      const from = at.input < before.input || at.output < before.output ? { input: 0, output: 0, cached: 0 } : before;
      usd += costOf(maker, model, { input: at.input - from.input, output: at.output - from.output, cached: Math.max(0, at.cached - from.cached) });
      before = at;
      return usd;
    },
    search() {
      usd += SEARCH[maker];
      return usd;
    },
    now: () => usd,
  };
}
