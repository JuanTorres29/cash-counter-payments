// Runs the pilot and writes what happened.
//   node run.mjs                                                        a rehearsal, with wallets in memory
//   docker compose -f network/compose.yml up --exit-code-from pilot     play money between two banks, and result.json
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { COUNTERS, pilot, summary } from "./pilot.mjs";
import { rehearsal } from "./rehearsal.mjs";
import { PAYERS } from "./rules.mjs";

const { values: asked } = parseArgs({ options: { network: { type: "boolean" }, result: { type: "string" } } });

const world = asked.network ? await (await import("./network/banks.mjs")).banks() : { ...rehearsal([...PAYERS, ...Object.keys(COUNTERS)]), every: 2 };
try {
  const result = await pilot({ ...world, say: console.log });
  const paid = result.payments.filter((p) => p.arrived).reduce((sum, p) => sum + p.cents, 0);
  const all = { day: new Date().toISOString().slice(0, 10), summary: { ...summary(result), paid }, books: await world.books?.(paid), ...result };
  console.log(all.summary, JSON.stringify(all.books ?? "no books in the rehearsal"));
  const { payments, arrived, exact, limitsUsedToTheCent } = all.summary;
  const agree = !all.books || (all.books.a.owed === paid && all.books.b.owed === -paid);
  if (arrived !== payments || exact !== payments || !result.refusals.every((r) => r.refused) || !limitsUsedToTheCent || !agree) {
    console.error("Something did not go as the rules say");
    process.exitCode = 1;
  }
  if (asked.result) writeFileSync(asked.result, `${JSON.stringify(all, null, 2)}\n`);
} finally {
  world.close?.();
}
