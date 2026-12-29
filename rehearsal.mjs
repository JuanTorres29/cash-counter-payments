// Wallets in memory, with the same calls as the real ones, to rehearse the pilot without an account.
// They keep the rules that the pilot depends on: a payment needs an approval, an approval has a limit for each period,
// and a quote asks for up to 1% more than the payment, rounded up to a cent. If the limit counts what is paid, that is what it uses.
import { randomUUID } from "node:crypto";
import { OpenPaymentsClientError } from "@interledger/open-payments";
import { proof } from "./payments.mjs";

const no = (status, description) => {
  throw new OpenPaymentsClientError("Refused", { status, description });
};

/** Which period of `R12/2027-01-01T00:00:00Z/P1M` we are in. Months, minutes and seconds are enough here. */
export function period(interval, now = new Date()) {
  const [, start, length] = interval.split("/");
  const from = new Date(start);
  const [, months] = /^P(\d+)M$/u.exec(length) ?? [];
  if (months) return Math.floor(((now.getUTCFullYear() - from.getUTCFullYear()) * 12 + now.getUTCMonth() - from.getUTCMonth()) / Number(months));
  const [, minutes = 0, seconds = 0] = /^PT(?:(\d+)M)?(?:(\d+)S)?$/u.exec(length);
  return Math.floor((now - from) / ((Number(minutes) * 60 + Number(seconds)) * 1000));
}

const MARGIN = 0.01;

export function rehearsal(names, { answer = "yes", forge = false } = {}) {
  const home = "https://wallet.example";
  const wallets = Object.fromEntries(
    names.map((name) => [name, { id: `${home}/${name}`, authServer: `${home}/auth`, resourceServer: `${home}/op`, assetCode: "USD", assetScale: 2 }]),
  );
  const asking = new Map();
  const tokens = new Map();
  const bills = new Map();
  const quotes = new Map();
  const sent = new Map();
  const give = (grant) => {
    const value = randomUUID();
    tokens.set(value, grant);
    return { access_token: { value, manage: `${home}/token/${value}`, access: [] }, continue: { access_token: { value }, uri: `${home}/continue/${value}` } };
  };
  const cents = (value) => ({ value: String(value), assetCode: "USD", assetScale: 2 });

  const client = {
    walletAddress: { get: async ({ url }) => Object.values(wallets).find((w) => w.id === url) ?? no(404, "No such wallet") },
    grant: {
      async request(_, { access_token: { access }, interact }) {
        const [wanted] = access;
        if (wanted.type !== "outgoing-payment") return give(wanted);
        if (!interact) return no(400, "The account holder has to approve it");
        const id = randomUUID();
        asking.set(id, { wanted, interact, secret: randomUUID(), reference: randomUUID() });
        return { interact: { redirect: `${home}/approve/${id}`, finish: asking.get(id).secret }, continue: { access_token: { value: id }, uri: `${home}/continue/${id}` } };
      },
      async continue({ accessToken }, { interact_ref: reference }) {
        const request = asking.get(accessToken);
        if (request?.reference !== reference) return no(401, "Not approved");
        return give({ ...request.wanted, spent: new Map() });
      },
    },
    token: {
      async rotate({ accessToken }) {
        const grant = tokens.get(accessToken);
        tokens.delete(accessToken);
        return give(grant);
      },
    },
    incomingPayment: {
      async create({ accessToken }, { walletAddress, incomingAmount }) {
        if (tokens.get(accessToken)?.type !== "incoming-payment") return no(403, "No access");
        const bill = { id: `${home}/op/incoming/${randomUUID()}`, walletAddress, incomingAmount, receivedAmount: cents(0) };
        bills.set(bill.id, bill);
        return { ...bill };
      },
      get: async ({ url }) => ({ ...bills.get(url) }),
    },
    quote: {
      async create({ accessToken }, { walletAddress, receiver }) {
        if (tokens.get(accessToken)?.type !== "quote") return no(403, "No access");
        const quote = { id: `${home}/op/quotes/${randomUUID()}`, walletAddress, receiver, debitAmount: cents(Math.ceil(Number(bills.get(receiver).incomingAmount.value) / (1 - MARGIN))) };
        quotes.set(quote.id, quote);
        return quote;
      },
    },
    outgoingPayment: {
      async create({ accessToken }, { walletAddress, quoteId }) {
        const grant = tokens.get(accessToken);
        if (grant?.type !== "outgoing-payment" || grant.identifier !== walletAddress) return no(403, "No access");
        const quote = quotes.get(quoteId);
        const bill = bills.get(quote.receiver);
        const { debitAmount, receiveAmount, interval } = grant.limits;
        const now = interval ? period(interval) : 0;
        const total = (grant.spent.get(now) ?? 0) + Number((receiveAmount ? bill.incomingAmount : quote.debitAmount).value);
        if (total > Number((receiveAmount ?? debitAmount).value)) return no(403, "Over the limit");
        grant.spent.set(now, total);
        bill.receivedAmount = bill.incomingAmount;
        const payment = { id: `${home}/op/outgoing/${randomUUID()}`, failed: false, debitAmount: quote.debitAmount, sentAmount: bill.incomingAmount };
        sent.set(payment.id, payment);
        return payment;
      },
      get: async ({ url }) => ({ ...sent.get(url) }),
      async getGrantSpentAmounts({ accessToken }) {
        const grant = tokens.get(accessToken);
        const used = cents(grant.spent.get(grant.limits.interval ? period(grant.limits.interval) : 0) ?? 0);
        return grant.limits.receiveAmount ? { spentDebitAmount: null, spentReceiveAmount: used } : { spentDebitAmount: used, spentReceiveAmount: null };
      },
    },
  };

  /** What the account holder does on the page of the wallet. */
  async function approve(page) {
    const request = asking.get(page.split("/").at(-1));
    const { uri, nonce } = request.interact.finish;
    const hash = forge ? "bm8=" : proof(nonce, request.secret, request.reference, wallets[names[0]].authServer);
    const query = new URLSearchParams(answer === "yes" ? { interact_ref: request.reference, hash } : { result: "grant_rejected" });
    await fetch(`${uri}?${query}`);
  }

  return { client, wallets, approve };
}
