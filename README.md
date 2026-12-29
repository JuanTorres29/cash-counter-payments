# Paying a cash counter with Open Payments

In many towns the bank is a shop. The customer asks for cash, the shopkeeper hands it out, and someone pays a few cents for the service. Here are twelve rules for that payment, written with [Open Payments](https://openpayments.dev), and a pilot that runs them with play money between two banks. Both banks run [Rafiki](https://rafiki.dev), the Interledger Foundation's open software.

Four can pay for the service: the customer, the customer's bank, a fund of all banks or the state. There are three ways to pay it: a flat price per operation, a price that rises as the counter gets quieter, and a monthly payment for staying open.

Every withdrawal starts with a payment for the cash, which the customer approves at the counter. The service is a separate payment. When the customer pays for it, the charge is in the same approval. The bank, the fund and the state approve it in advance, up to a monthly limit.

## What the pilot checks

1. Each rule runs once, at a quiet, a middle or a busy counter, and the shop receives the exact amount.
2. A payment over the monthly limit does not go through.
3. When a new period starts, the limit is available again without a new approval.
4. At the end, the two banks agree on what one owes the other.

It does not check that the cash changed hands or how quiet a counter really is, because Open Payments has no way to say it. The prices in [rules.mjs](rules.mjs) are examples.

## Run it

```
npm ci
npm test
node run.mjs                                                      a rehearsal, with wallets in memory
docker compose -f network/compose.yml up --exit-code-from pilot   two banks, and what happened in result.json
```

The last one needs Docker and nothing else: no account, no keys and no real money.

| File | What it has |
| --- | --- |
| [rules.mjs](rules.mjs) | The twelve rules, with no payments in them |
| [payments.mjs](payments.mjs) | Approvals, payments and the wait for the money |
| [pilot.mjs](pilot.mjs) | The checks |
| [network/](network) | The two banks |
| [rehearsal.mjs](rehearsal.mjs) | Wallets in memory, with the same calls as the real ones |
