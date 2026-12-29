import assert from "node:assert/strict";
import test from "node:test";
import { COMMISSION, FORMULAS, PAYERS, SHARE, monthly, toApprove, withdrawal } from "../rules.mjs";

const cash = 2000;

test("the customer always approves the cash, and the charge only when the customer pays for the service", () => {
  for (const payer of PAYERS) {
    for (const formula of Object.keys(FORMULAS)) {
      const payments = withdrawal({ payer, formula, operations: 300, cash });
      const service = FORMULAS[formula].perOperation(300);
      assert.equal(payments[0].from, "customer");
      assert.equal(payments[0].amount, cash);
      assert.equal(toApprove(payments), cash + (payer === "customer" ? service : 0));
      assert.equal(payments.length, service ? 2 : 1);
    }
  }
});

test("the rising price never pays a quiet counter less for an operation than a busy one", () => {
  const { perOperation } = FORMULAS.rising;
  for (let operations = 1; operations < 2000; operations++) assert.ok(perOperation(operations) >= perOperation(operations + 1), `at ${operations}`);
  assert.equal(perOperation(800), COMMISSION);
  assert.equal(perOperation(199), 40);
  assert.equal(perOperation(200), 24);
});

test("the monthly payment is what a busy counter earns, and it does not depend on the operations", () => {
  assert.equal(monthly({ payer: "fund", formula: "open", operations: 10 }), 6400);
  assert.equal(monthly({ payer: "fund", formula: "open", operations: 1400 }), 6400);
  assert.equal(monthly({ payer: "customer", formula: "open", operations: 300 }) * SHARE, 6400);
  assert.equal(monthly({ payer: "bank", formula: "flat", operations: 800 }), 6400);
});

test("every amount is a whole number of cents", () => {
  for (const payer of PAYERS) for (const formula of Object.keys(FORMULAS)) assert.ok(Number.isInteger(monthly({ payer, formula, operations: 713 })));
});
