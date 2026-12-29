// Open Payments, step by step: ask for approval, pay within it, and see when the money arrives.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { isFinalizedGrantWithAccessToken, isPendingGrant } from "@interledger/open-payments";

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const amount = (wallet, cents) => ({ value: String(cents), assetCode: wallet.assetCode, assetScale: wallet.assetScale });

/** The wallet proves that the answer comes from the account holder's approval, and not from someone who guessed the link. */
export const proof = (ours, theirs, reference, server) => createHash("sha256").update(`${ours}\n${theirs}\n${reference}\n${server}`).digest("base64");
/** Some wallets send the proof in the alphabet of web addresses, without the padding. */
export const same = (a, b) => {
  const plain = (x) => x.replaceAll("-", "+").replaceAll("_", "/").replaceAll(" ", "+").replace(/=+$/u, "");
  return plain(a) === plain(b);
};

/** Waits for the wallet to send the account holder back, once. */
export function landing(port, seconds) {
  let arrived;
  const answer = new Promise((done) => (arrived = done));
  const late = setTimeout(() => arrived(null), seconds * 1000);
  const server = createServer((request, response) => {
    const query = new URL(request.url, `http://localhost:${port}`).searchParams;
    response.end("Done. You can close this page.");
    if (query.has("interact_ref") || query.has("result")) arrived({ reference: query.get("interact_ref"), hash: query.get("hash"), result: query.get("result") });
  }).listen(port);
  const close = () => {
    clearTimeout(late);
    server.close();
    server.closeIdleConnections();
  };
  return { uri: `http://localhost:${port}/approved`, answer, close };
}

/**
 * The account holder approves payments up to a limit, once or for every period of an interval.
 * The limit counts what leaves the account ("paid") or what the shops get ("received").
 * `approve` receives the page of the wallet where the account holder says yes.
 */
export async function approval({ client, from, limit, counts = "paid", interval, approve, port = 3390, seconds = 120 }) {
  const back = landing(port, seconds);
  try {
    const nonce = randomUUID();
    const asked = Date.now();
    const pending = await client.grant.request(
      { url: from.authServer },
      {
        access_token: {
          access: [
            {
              identifier: from.id,
              type: "outgoing-payment",
              actions: ["create", "read", "list"],
              limits: { [counts === "received" ? "receiveAmount" : "debitAmount"]: amount(from, limit), ...(interval ? { interval } : {}) },
            },
          ],
        },
        interact: { start: ["redirect"], finish: { method: "redirect", uri: back.uri, nonce } },
      },
    );
    if (!isPendingGrant(pending)) throw new Error("The wallet did not ask the account holder");
    await approve(pending.interact.redirect);
    const said = await back.answer;
    if (!said?.reference) throw new Error(said ? "The account holder said no" : "Nobody answered the approval");
    // The server may sign its own address with or without the last slash.
    const servers = [from.authServer, `${from.authServer.replace(/\/$/u, "")}/`];
    if (!servers.some((server) => same(said.hash, proof(nonce, pending.interact.finish, said.reference, server)))) throw new Error("The answer does not match the approval");
    // The server says how long to wait before asking for the result. A person takes longer than that to answer.
    await pause(asked + (pending.continue.wait ?? 0) * 1000 + 200 - Date.now());
    const grant = await client.grant.continue({ url: pending.continue.uri, accessToken: pending.continue.access_token.value }, { interact_ref: said.reference });
    if (!isFinalizedGrantWithAccessToken(grant)) throw new Error("The approval was not finished");
    return { from, limit, counts, interval, token: grant.access_token.value, manage: grant.access_token.manage };
  } finally {
    back.close();
  }
}

/** An access token lasts for minutes and the approval for as long as its interval. A new token does not need a new approval. */
export async function renew(client, approved) {
  const { access_token: token } = await client.token.rotate({ url: approved.manage, accessToken: approved.token });
  return { ...approved, token: token.value, manage: token.manage };
}

const access = async (client, wallet, type, actions) => {
  const grant = await client.grant.request({ url: wallet.authServer }, { access_token: { access: [{ type, actions }] } });
  if (!isFinalizedGrantWithAccessToken(grant)) throw new Error(`No access for ${type}`);
  return grant.access_token.value;
};

/** The shop opens a payment for an exact amount, and the payer's wallet says what it will take out for it. */
export async function prepare({ client, from, to, cents, note }) {
  const token = await access(client, to, "incoming-payment", ["create", "read"]);
  const incoming = await client.incomingPayment.create(
    { url: to.resourceServer, accessToken: token },
    { walletAddress: to.id, incomingAmount: amount(to, cents), ...(note ? { metadata: { description: note } } : {}) },
  );
  const quote = await client.quote.create(
    { url: from.resourceServer, accessToken: await access(client, from, "quote", ["create", "read"]) },
    { walletAddress: from.id, receiver: incoming.id, method: "ilp" },
  );
  return { client, from, to, cents, incoming, token, quote, debit: Number(quote.debitAmount.value) };
}

/** Sends a prepared payment under an approval. The wallet refuses it if it does not fit. */
export async function send(prepared, approved) {
  const { client, from, quote } = prepared;
  const outgoing = await client.outgoingPayment.create({ url: from.resourceServer, accessToken: approved.token }, { walletAddress: from.id, quoteId: quote.id });
  return { ...prepared, outgoing };
}

/** Waits until the shop has the whole amount. */
export async function arrived({ client, incoming, token, cents }, { seconds = 60, every = 250 } = {}) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const now = await client.incomingPayment.get({ url: incoming.id, accessToken: token });
    if (Number(now.receivedAmount.value) >= cents) return true;
    await pause(every);
  }
  return false;
}

/** What left the payer's account. The wallet sets aside what it quoted and gives back what it did not use. */
export async function sent({ client, outgoing }, approved) {
  const now = await client.outgoingPayment.get({ url: outgoing.id, accessToken: approved.token });
  return Number(now.sentAmount.value);
}

/** What has been used of an approval in the current period. */
export const spent = async (client, approved) => {
  const s = await client.outgoingPayment.getGrantSpentAmounts({ url: approved.from.resourceServer, accessToken: approved.token });
  return Number((approved.counts === "received" ? s.spentReceiveAmount : s.spentDebitAmount)?.value ?? 0);
};
