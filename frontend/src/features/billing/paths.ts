const base = (messId: string) => `/m/${encodeURIComponent(messId)}/billing`;
const e = encodeURIComponent;

export const billingPaths = {
  overview: (messId: string) => base(messId),
  accounts: (messId: string) => `${base(messId)}/accounts`,
  account: (messId: string, memberId: string) => `${base(messId)}/accounts/${e(memberId)}`,
  subscriptions: (messId: string) => `${base(messId)}/subscriptions`,
  adjustments: (messId: string) => `${base(messId)}/adjustments`,
  cycles: (messId: string) => `${base(messId)}/cycles`,
  cycle: (messId: string, cycleId: string) => `${base(messId)}/cycles/${e(cycleId)}`,
  statement: (messId: string, statementId: string) => `${base(messId)}/statements/${e(statementId)}`,
  plans: (messId: string) => `${base(messId)}/plans`,
  plan: (messId: string, planId: string) => `${base(messId)}/plans/${e(planId)}`,
  items: (messId: string) => `${base(messId)}/items`,
  policy: (messId: string) => `${base(messId)}/policy`,
};
