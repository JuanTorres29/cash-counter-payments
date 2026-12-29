import assert from "node:assert/strict";
import test from "node:test";
import { approval, arrived, prepare, proof, renew, same, send, sent, spent } from "../payments.mjs";
import { COUNTERS, cap, pilot, plan, summary } from "../pilot.mjs";
import { period, rehearsal } from "../rehearsal.mjs";
import { PAYERS } from "../rules.mjs";

const names = [...PAYERS, ...Object.keys(COUNTERS)];
const pay = async (world, from, to, cents, approved) => send(await prepare({ client: world.client, from: world.wallets[from], to: world.wallets[to], cents }), approved);

test("the proof is the one in the example of the documentation", () => {
  // https://openpayments.dev/identity/hash-verification/
  const ours = proof("VJLO6A4CATR0KRO", "MBDOFXG4Y5CVJCX821LH", "4IFWWIKYB2PQ6U56NL1", "https://server.example.com/tx");
  assert.equal(same(ours, "x-gguKWTj8rQf7d7i3w3UhzvuJ5bpOlKyAlVpLxBffY"), true);
  assert.equal(same(ours, "x-gguKWTj8rQf7d7i3w3UhzvuJ5bpOlKyAlVpLxBffZ"), false);
});

test("a payment needs an approval, and stays within it", async () => {
  const world = rehearsal(names);
  const approved = await approval({ client: world.client, from: world.wallets.fund, limit: 100, approve: world.approve, port: 3401 });
  const done = await pay(world, "fund", "quiet", 60, approved);
  assert.equal(await arrived(done), true);
  assert.equal(await sent(done, approved), 60);
  await assert.rejects(pay(world, "fund", "quiet", 60, approved), /Refused/u);
  assert.equal(await spent(world.client, approved), 61);
  await assert.rejects(pay(world, "bank", "quiet", 10, approved), /Refused/u);
});

test("a new token keeps the approval and what was spent of it", async () => {
  const world = rehearsal(names);
  const approved = await approval({ client: world.client, from: world.wallets.fund, limit: 100, approve: world.approve, port: 3404 });
  await pay(world, "fund", "quiet", 60, approved);
  const again = await renew(world.client, approved);
  await assert.rejects(pay(world, "fund", "quiet", 10, approved), /Refused/u);
  await assert.rejects(pay(world, "fund", "quiet", 60, again), /Refused/u);
  assert.equal(await arrived(await pay(world, "fund", "quiet", 30, again)), true);
});

test("when the account holder says no, nothing is approved", async () => {
  const world = rehearsal(names, { answer: "no" });
  await assert.rejects(approval({ client: world.client, from: world.wallets.customer, limit: 100, approve: world.approve, port: 3402 }), /said no/u);
});

test("an answer with a forged proof is not an approval", async () => {
  const world = rehearsal(names, { forge: true });
  await assert.rejects(approval({ client: world.client, from: world.wallets.customer, limit: 100, approve: world.approve, port: 3403 }), /does not match/u);
});

test("the periods follow the calendar", () => {
  const interval = "R12/2027-01-01T00:00:00Z/P1M";
  assert.equal(period(interval, new Date("2027-01-31T23:59:59Z")), 0);
  assert.equal(period(interval, new Date("2027-02-01T00:00:00Z")), 1);
  assert.equal(period("R5/2027-01-01T00:00:00Z/PT120S", new Date("2027-01-01T00:04:00Z")), 2);
});

test("each payer approves in advance what its rules cost, to the cent", () => {
  assert.equal(plan.length, 12);
  assert.deepEqual(PAYERS.map(cap), [160, 6400 + 8 + 8, 6400 + 8 + 24, 6400 + 8 + 10]);
});

test("the whole pilot, in memory", async () => {
  const world = rehearsal(names);
  const result = await pilot({ ...world, every: 2 });
  const { rules, payments, arrived: came, exact, refused, limitsUsedToTheCent, services } = summary(result);
  assert.deepEqual({ rules, payments, came, exact, refused, limitsUsedToTheCent }, { rules: 12, payments: 48, came: 48, exact: 48, refused: "5 of 5", limitsUsedToTheCent: true });
  assert.deepEqual(services, { paid: 10, received: 12 });
});
