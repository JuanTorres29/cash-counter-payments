// Twelve rules: four payers and three ways to pay a shop for a cash operation.
// Amounts are in US cents. The prices are examples that exercise the payments. They are not a proposal for how much to pay.

export const PAYERS = ["customer", "bank", "fund", "state"];

/** What a shop earns today for one operation. The official study puts it at 7 to 9 US cents. */
export const COMMISSION = 8;

/** Operations a month at the average counter before instant payments arrived. */
export const BUSY = 800;

/** Customers who would share a monthly payment, when customers are the ones who pay. */
export const SHARE = 40;

/** A price that rises as the counter gets quieter, in bands, like the British fund for remote cash machines. */
export const BANDS = [
  [200, 40],
  [400, 24],
  [600, 14],
  [800, 10],
  [Infinity, COMMISSION],
];

export const FORMULAS = {
  flat: { perOperation: () => COMMISSION, perMonth: () => 0 },
  rising: { perOperation: (operations) => BANDS.find(([below]) => operations < below)[1], perMonth: () => 0 },
  open: { perOperation: () => 0, perMonth: (payer) => (BUSY * COMMISSION) / (payer === "customer" ? SHARE : 1) },
};

/** One withdrawal at a counter: the cash, which always comes from the customer, and the shopkeeper's service. */
export function withdrawal({ payer, formula, operations, cash }) {
  const service = FORMULAS[formula].perOperation(operations);
  const payments = [{ what: "cash", from: "customer", amount: cash }];
  if (service) payments.push({ what: "service", from: payer, amount: service });
  return payments;
}

/** What the customer has to approve at the counter. When the customer is the payer, the charge is in it. */
export const toApprove = (payments) => payments.filter((p) => p.from === "customer").reduce((sum, p) => sum + p.amount, 0);

/** What a payer owes one counter for a month. */
export const monthly = ({ payer, formula, operations }) => FORMULAS[formula].perOperation(operations) * operations + FORMULAS[formula].perMonth(payer);
