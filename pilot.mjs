// The pilot: every rule once, a payment over each limit, and a limit that renews itself.
import { FORMULAS, PAYERS, monthly, withdrawal } from "./rules.mjs";
import { approval, arrived, prepare, renew, send, sent, spent } from "./payments.mjs";

/** Three counters and their operations in a month. */
export const COUNTERS = { quiet: 300, middle: 713, busy: 1400 };

/** What each payer approves in advance for a month. */
export const CAPS = { customer: 200, bank: 7000, fund: 7000, state: 7000 };

const CASH = 2000;
const TOO_MUCH = 1000;

/** From the first day of this month, this month and eleven more. */
const year = (now) => `R11/${now.toISOString().slice(0, 7)}-01T00:00:00Z/P1M`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export async function pilot({ client, wallets, approve, say = () => {}, every = 120 }) {
  const payments = [];
  const refusals = [];

  const ask = async (rule, what, from, to, cents) => ({
    rule,
    what,
    who: { from, to },
    ...(await prepare({ client, from: wallets[from], to: wallets[to], cents, note: `${what}, ${rule}` })),
  });

  /** Pays one amount and notes how long the shop waited for it. */
  async function pay(ready, approved) {
    const { rule, what, who, cents, debit } = ready;
    const start = Date.now();
    const done = await send(ready, approved);
    const all = await arrived(done);
    const seconds = (Date.now() - start) / 1000;
    payments.push({ rule, what, ...who, cents, quoted: debit, sent: await sent(done, approved), seconds, arrived: all });
    say(`${rule}: ${what}, ${cents} cents from ${who.from} to the ${who.to} counter, ${all ? "arrived" : "NOT ARRIVED"} in ${seconds.toFixed(1)} s`);
  }

  /** Tries a payment that should not go through, and notes who stopped it. */
  async function tooMuch(ready, approved) {
    const { rule, who, cents } = ready;
    let by = null;
    try {
      const done = await send(ready, approved);
      if (!(await arrived(done, { seconds: 15 }))) by = { status: null, reason: "It was accepted and never arrived" };
    } catch (error) {
      by = { status: error.status ?? null, reason: error.description ?? error.message };
    }
    refusals.push({ rule, ...who, cents, refused: Boolean(by), ...by });
    say(`${rule}: ${cents} cents over the limit, ${by ? `refused (${by.status}: ${by.reason})` : "WENT THROUGH"}`);
  }

  const standing = {};
  for (const payer of PAYERS) {
    standing[payer] = await approval({ client, from: wallets[payer], limit: CAPS[payer], interval: year(new Date()), approve });
    say(`${payer}: approved up to ${CAPS[payer]} cents a month`);
  }

  const counters = Object.keys(COUNTERS);
  const rules = [];
  for (const [i, payer] of PAYERS.entries()) {
    for (const [j, formula] of Object.keys(FORMULAS).entries()) {
      const rule = `${payer}, ${formula}`;
      const counter = counters[(i + j) % counters.length];
      const operations = COUNTERS[counter];

      const steps = [];
      for (const { what, from, amount } of withdrawal({ payer, formula, operations, cash: CASH })) steps.push(await ask(rule, what, from, counter, amount));
      const hers = steps.filter((s) => s.who.from === "customer").reduce((sum, s) => sum + s.debit, 0);
      const now = await approval({ client, from: wallets.customer, limit: hers, approve });
      for (const step of steps) await pay(step, step.who.from === "customer" ? now : standing[payer]);

      const bill = FORMULAS[formula].perMonth(payer);
      if (bill) await pay(await ask(rule, "month", payer, counter, bill), standing[payer]);
      rules.push({ rule, counter, operations, approved: hers, aMonth: monthly({ payer, formula, operations }) });
    }
    await tooMuch(await ask(payer, "over the limit", payer, "quiet", TOO_MUCH), standing[payer]);
  }

  const used = {};
  for (const payer of PAYERS) used[payer] = { limit: CAPS[payer], spent: await spent(client, standing[payer]) };

  const began = new Date(Math.floor(Date.now() / 1000) * 1000);
  const short = await approval({ client, from: wallets.fund, limit: 100, interval: `R5/${began.toISOString().replace(".000", "")}/PT${every}S`, approve });
  const round = () => Math.floor((Date.now() - began) / 1000 / every);
  const first = round();
  await pay(await ask("renewal", "first period", "fund", "quiet", 90), short);
  const again = await ask("renewal", "over the limit", "fund", "quiet", 90);
  if (round() === first) await tooMuch(again, short);
  while (round() === first) await pause(Math.min(1000, every * 100));
  await pay(await ask("renewal", "next period", "fund", "quiet", 90), await renew(client, short));

  return { counters: COUNTERS, caps: CAPS, rules, payments, refusals, used, every };
}

/** The few numbers that say whether it worked. */
export function summary({ payments, refusals, rules, used }) {
  const waits = payments.map((p) => p.seconds).sort((a, b) => a - b);
  return {
    rules: rules.length,
    payments: payments.length,
    arrived: payments.filter((p) => p.arrived).length,
    exact: payments.filter((p) => p.sent === p.cents).length,
    refused: `${refusals.filter((r) => r.refused).length} of ${refusals.length}`,
    withinLimits: Object.values(used).every((u) => u.spent <= u.limit),
    quotedOver: Math.max(...payments.map((p) => p.quoted - p.cents)),
    medianSeconds: waits[Math.floor(waits.length / 2)],
    longestSeconds: waits.at(-1),
  };
}
