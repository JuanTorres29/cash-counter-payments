// Two banks, each with its own books, that run Rafiki, the Interledger Foundation's open software.
// Rafiki keeps the approvals and moves the money. This file does what it leaves to each bank:
// the accounts of its customers, the money behind each payment, and the yes of the account holder.
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createAuthenticatedClient } from "@interledger/open-payments";
import { COUNTERS } from "../pilot.mjs";
import { PAYERS } from "../rules.mjs";

const { OPERATOR_TENANT_ID: tenant, ADMIN_API_SECRET: secret, IDENTITY_SERVER_SECRET: consent } = process.env;

/** What each account starts with, and how much one bank lets the other owe it. In cents. */
const OPENING = 1_000_000;
const CREDIT = 10_000_000;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(works, what, seconds) {
  const late = Date.now() + seconds * 1000;
  for (;;) {
    try {
      if (await works()) return;
    } catch (error) {
      if (Date.now() > late) throw new Error(`${what}: ${error.message}`);
    }
    if (Date.now() > late) throw new Error(`${what}: not after ${seconds} seconds`);
    await pause(500);
  }
}

/** The same object with its keys in order, which is how the signature of a request is made. */
const sorted = (x) => {
  if (Array.isArray(x)) return x.map(sorted);
  if (x === null || typeof x !== "object") return x;
  return Object.fromEntries(Object.keys(x).sort().map((key) => [key, sorted(x[key])]));
};

/** One bank: its line to its own Rafiki, its accounts and its answers. */
function bank(name) {
  const accounts = new Map();
  let asset;
  let peer;

  async function admin(operationName, query, variables) {
    const body = { operationName, query, variables };
    const time = Date.now();
    const digest = createHmac("sha256", secret).update(`${time}.${JSON.stringify(sorted(body))}`).digest("hex");
    const response = await fetch(`http://${name}-backend:3001/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", "tenant-id": tenant, signature: `t=${time}, v1=${digest}` },
      body: JSON.stringify(body),
    });
    const answer = await response.json();
    if (answer.errors) throw new Error(`${name}, ${operationName}: ${answer.errors[0].message}`);
    return answer.data;
  }

  async function order(what, input, fields) {
    const type = `${what[0].toUpperCase()}${what.slice(1)}Input`;
    const data = await admin(what, `mutation ${what}($input: ${type}!) { ${what}(input: $input) { ${fields} } }`, { input });
    return data[what];
  }

  const ready = () =>
    until(
      async () => {
        await admin("assets", "query assets($first: Int) { assets(first: $first) { edges { node { id } } } }", { first: 1 });
        await fetch(`http://${name}-auth:3006/`);
        return true;
      },
      `Bank ${name}`,
      240,
    );

  /** Opens for business in dollars, and connects with the other bank. */
  async function open(other) {
    asset = (await order("createAsset", { code: "USD", scale: 2 }, "asset { id }")).asset.id;
    await order("depositAssetLiquidity", { assetId: asset, amount: CREDIT, id: randomUUID(), idempotencyKey: randomUUID() }, "success");
    const http = { incoming: { authTokens: [`${other}-to-${name}`] }, outgoing: { endpoint: `http://${other}-backend:3002`, authToken: `${name}-to-${other}` } };
    peer = (await order("createPeer", { assetId: asset, name: `Bank ${other}`, staticIlpAddress: `test.bank-${other}`, http, initialLiquidity: CREDIT, routes: [] }, "peer { id }")).peer.id;
  }

  async function account(who, balance = OPENING) {
    const { walletAddress } = await order(
      "createWalletAddress",
      { assetId: asset, address: `https://${name}-backend:3003/${who}`, publicName: who, additionalProperties: [] },
      "walletAddress { id address }",
    );
    accounts.set(walletAddress.id, { who, opening: balance, balance });
    return walletAddress;
  }

  const key = (walletAddressId, jwk) => order("createWalletAddressKey", { walletAddressId, jwk }, "walletAddressKey { id }");

  /** What Rafiki tells the bank about the payments of its customers. */
  async function hear({ type, data }) {
    const mine = accounts.get(data.walletAddressId);
    if (type === "outgoing_payment.created") {
      const amount = Number(data.debitAmount.value);
      if (mine.balance < amount) return order("cancelOutgoingPayment", { id: data.id, reason: "Not enough money" }, "payment { id }");
      mine.balance -= amount;
      return order("depositOutgoingPaymentLiquidity", { outgoingPaymentId: data.id, idempotencyKey: data.id }, "success");
    }
    if (type === "outgoing_payment.completed" || type === "outgoing_payment.failed") mine.balance += Number(data.balance);
    if (type === "incoming_payment.completed") mine.balance += Number(data.receivedAmount.value);
  }

  /** The account holder says yes. In a real bank this is a page behind the login of the customer. */
  async function approve(page) {
    const start = await fetch(page, { redirect: "manual" });
    const cookie = start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const [, id, nonce] = /\/interact\/([^/]+)\/([^/?]+)/u.exec(page) ?? [];
    const headers = { "x-idp-secret": consent, cookie };
    const yes = await fetch(`http://${name}-auth:3009/grant/${id}/${nonce}/accept`, { method: "POST", headers });
    if (!yes.ok) throw new Error(`Bank ${name} did not take the approval: ${yes.status}`);
    const finish = await fetch(`${new URL(page).origin}/interact/${id}/${nonce}/finish`, { headers, redirect: "manual" });
    await fetch(finish.headers.get("location"));
  }

  /** What moved in each account, and what this bank says that one of the two owes the other. */
  async function books() {
    const { peer: other } = await admin("peer", "query peer($id: String!) { peer(id: $id) { liquidity } }", { id: peer });
    return {
      accounts: Object.fromEntries([...accounts.values()].map(({ who, opening, balance }) => [who, balance - opening])),
      owed: Number(other.liquidity) - CREDIT,
    };
  }

  return { ready, open, account, key, hear, approve, books };
}

export async function banks() {
  const a = bank("a");
  const b = bank("b");

  const listening = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    response.end();
    const who = { "/a": a, "/b": b }[request.url];
    if (request.method !== "POST" || !who) return;
    await who.hear(JSON.parse(Buffer.concat(parts))).catch((error) => console.error(error.message));
  }).listen(8888);
  const close = () => {
    listening.close();
    listening.closeAllConnections();
  };

  await Promise.all([a.ready(), b.ready()]);
  await a.open("b");
  await b.open("a");
  const addresses = {};
  for (const who of PAYERS) addresses[who] = (await a.account(who)).address;
  for (const who of Object.keys(COUNTERS)) addresses[who] = (await b.account(who, 0)).address;

  // The program that opens the payments at the counter has its own address, and signs every request with its key.
  const app = await b.account("app", 0);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { x } = publicKey.export({ format: "jwk" });
  await b.key(app.id, { kid: "app", x, alg: "EdDSA", kty: "OKP", crv: "Ed25519" });
  const client = await createAuthenticatedClient({ walletAddressUrl: app.address, keyId: "app", privateKey, useHttp: true, logLevel: "silent" });

  const wallets = {};
  for (const [who, url] of Object.entries(addresses)) wallets[who] = await client.walletAddress.get({ url });

  /** The books of the two banks, once the last payment is written in both. */
  async function books(paid) {
    let now;
    const total = (accounts) => Object.values(accounts).reduce((sum, x) => sum + x, 0);
    await until(
      async () => {
        now = { a: await a.books(), b: await b.books() };
        return total(now.b.accounts) === paid && total(now.a.accounts) === -paid;
      },
      "The books",
      30,
    ).catch((error) => console.error(error.message));
    return now;
  }

  return { client, wallets, approve: a.approve, close, books };
}
