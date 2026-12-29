# Paying a cash counter with Open Payments

In many towns the bank is a shop. The customer asks for cash, the shopkeeper hands it out, and someone pays a few cents for the service. Here are twelve rules for that payment, written with [Open Payments](https://openpayments.dev), and a pilot that runs them with play money between two banks. Both banks run [Rafiki](https://rafiki.dev), the Interledger Foundation's open software.

Four can pay for the service: the customer, the customer's bank, a fund of all banks or the state. There are three ways to pay it: a flat price per operation, a price that rises as the counter gets quieter, and a monthly payment for staying open.

Every withdrawal starts with a payment for the cash, which the customer approves at the counter. The service is a separate payment. When the customer pays for it, the charge is in the same approval. The bank, the fund and the state approve it in advance, up to a monthly limit.

## What happened

I ran the pilot on December 29, 2026. Each rule ran once, at a quiet, a middle or a busy counter, and every check passed. The numbers are in [result.json](result.json).

| What was checked | Result |
| --- | --- |
| The shops receive the exact amount | 48 of 48 payments |
| Once a limit is used up, one more cent does not go through | Refused in all 5 tries |
| When a new period starts, the limit is available again without a new approval | Yes, with a period of two minutes |
| The two banks agree on what one owes the other | $438.00 in both books |

The pilot also showed how to write the limit. Before a payment, Rafiki quotes up to 1% more than the amount, rounded up to a cent, and later gives back what it did not use. The quote for an 8-cent service is 9 cents. A limit can count what the payer spends or what the shop receives, and the extra cent only uses up the first kind. With a limit of 96 cents, the first kind paid for 10 services and the second for 12. For that reason the bank, the fund and the state approve what the shops receive here.

## What it does not show

- Whether the cash changed hands, or how quiet a counter really is. Open Payments has no place for either.
- How long a payment takes on a real network. Each one took less than a second, with both banks on one computer.
- How much to pay a shop. The prices in [rules.mjs](rules.mjs) are examples.

## Run it

```
npm ci
npm test
node run.mjs                                                      a rehearsal, with wallets in memory
docker compose -f network/compose.yml up --exit-code-from pilot   two banks, and what happened in result.json
```

The last one needs Docker, and it takes about four minutes. It uses no account, no keys and no real money.

| File | What it has |
| --- | --- |
| [rules.mjs](rules.mjs) | The twelve rules, with no payments in them |
| [payments.mjs](payments.mjs) | Approvals, payments and the wait for the money |
| [pilot.mjs](pilot.mjs) | The checks |
| [network/](network) | The two banks |
| [rehearsal.mjs](rehearsal.mjs) | Wallets in memory, with the same calls as the real ones |
