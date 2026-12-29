// The pilot: every rule once, one cent over each limit, a limit that renews itself, and two ways to count a limit.
import { COMMISSION, FORMULAS, PAYERS, monthly, withdrawal } from "./rules.mjs";
import { approval, arrived, prepare, renew, send, sent, spent } from "./payments.mjs";

/** Three counters and their operations in a month. */
export const COUNTERS = { quiet: 300, middle: 713, busy: 1400 };

const CASH = 2000;
const SERVICES = 12;

const add = (numbers) => numbers.reduce((sum, n) => sum + n, 0);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** From the first day of this month, this month and eleven more. */
const year = (now) => `R11/${now.toISOString().slice(0, 7)}-01T00:00:00Z/P1M`;

/** The twelve rules, each at one counter: what a withdrawal pays, and what the payer owes for the month. */
const counters = Object.keys(COUNTERS);
export const plan = PAYERS.flatMap((payer, i) =>
  Object.keys(FORMULAS).map((formula, j) => {
    const counter = counters[(i + j) % counters.length];
    const operations = COUNTERS[counter];
    return { rule: `${payer}, ${formula}`, payer, formula, counter, operations, steps: withdrawal({ payer, formula, operations, cash: CASH }), month: FORMULAS[formula].perMonth(payer) };
  }),
);

/** What each payer approves in advance: what its rules cost here, to the cent. The customer approves each withdrawal at the counter. */
export const cap = (payer) => add(plan.filter((p) => p.payer === payer).flatMap((p) => [p.month, ...(payer === "customer" ? [] : p.steps.filter((s) => s.from === payer).map((s) => s.amount))]));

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
    say(`${rule}: one more payment of ${cents} cents, ${by ? `refused (${by.status}: ${by.reason})` : "WENT THROUGH"}`);
  }

  const standing = {};
  for (const payer of PAYERS) {
    standing[payer] = await approval({ client, from: wallets[payer], limit: cap(payer), counts: "received", interval: year(new Date()), approve });
    say(`${payer}: approved up to ${cap(payer)} cents a month for the shops`);
  }

  const rules = [];
  const used = {};
  for (const payer of PAYERS) {
    for (const { rule, formula, counter, operations, steps, month } of plan.filter((p) => p.payer === payer)) {
      const ready = [];
      for (const { what, from, amount } of steps) ready.push(await ask(rule, what, from, counter, amount));
      const hers = add(ready.filter((s) => s.who.from === "customer").map((s) => s.debit));
      const now = await approval({ client, from: wallets.customer, limit: hers, approve });
      for (const step of ready) await pay(step, step.who.from === "customer" ? now : standing[payer]);
      if (month) await pay(await ask(rule, "month", payer, counter, month), standing[payer]);
      rules.push({ rule, counter, operations, approvedAtTheCounter: hers, aMonth: monthly({ payer, formula, operations }) });
    }
    await tooMuch(await ask(payer, "one cent more", payer, "quiet", 1), standing[payer]);
    used[payer] = { limit: cap(payer), spent: await spent(client, standing[payer]) };
  }

  const began = new Date(Math.floor(Date.now() / 1000) * 1000);
  const short = await approval({ client, from: wallets.fund, limit: 90, counts: "received", interval: `R5/${began.toISOString().replace(".000", "")}/PT${every}S`, approve });
  const round = () => Math.floor((Date.now() - began) / 1000 / every);
  const first = round();
  await pay(await ask("renewal", "first period", "fund", "quiet", 90), short);
  const again = await ask("renewal", "one cent more", "fund", "quiet", 1);
  if (round() === first) await tooMuch(again, short);
  while (round() === first) await pause(Math.min(1000, every * 100));
  await pay(await ask("renewal", "next period", "fund", "quiet", 90), await renew(client, short));

  // A limit that should pay for twelve services, counted by what leaves the payer's account and by what the shop receives.
  const services = {};
  for (const counts of ["paid", "received"]) {
    const approved = await approval({ client, from: wallets.fund, limit: SERVICES * COMMISSION, counts, approve });
    services[counts] = 0;
    for (let refused = false; !refused; ) {
      const ready = await ask(`limit by what is ${counts}`, "service", "fund", "busy", COMMISSION);
      try {
        await pay(ready, approved);
        services[counts] += 1;
      } catch (error) {
        if (error.status !== 403) throw error;
        refused = true;
      }
    }
    say(`a limit of ${SERVICES * COMMISSION} cents, counted by what is ${counts}: ${services[counts]} services of ${COMMISSION} cents`);
  }

  return { counters: COUNTERS, rules, payments, refusals, used, services, every };
}

/** The few numbers that say whether it worked. */
export function summary({ payments, refusals, rules, used, services }) {
  const waits = payments.map((p) => p.seconds).sort((a, b) => a - b);
  return {
    rules: rules.length,
    payments: payments.length,
    arrived: payments.filter((p) => p.arrived).length,
    exact: payments.filter((p) => p.sent === p.cents).length,
    refused: `${refusals.filter((r) => r.refused).length} of ${refusals.length}`,
    limitsUsedToTheCent: Object.values(used).every((u) => u.spent === u.limit),
    services,
    medianSeconds: waits[Math.floor(waits.length / 2)],
    longestSeconds: waits.at(-1),
  };
}
