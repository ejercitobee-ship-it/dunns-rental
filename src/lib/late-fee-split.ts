/**
 * How much of a payment pays a late fee assessed at the same time.
 *
 * Rent for the month comes first, then the fee, and only what is left spills
 * forward. Never more than the cash actually handed over (a credit balance
 * cannot pay a late fee), never more than the fee. Result is in dollars,
 * rounded to cents.
 *
 *   $1,250 cash, $1,225 rent due, $25 fee  -> 25
 *   $1,225 cash, $1,225 rent due, $25 fee  -> 0   (fee stays assessed, unpaid)
 *   $1,240 cash, $1,225 rent due, $25 fee  -> 15  (part of the fee)
 *   $25 cash, rent already paid, $25 fee   -> 25
 */
export function lateFeeFromPayment(
  cash: number,
  creditApplied: number,
  rentBalance: number,
  fee: number,
): number {
  if (!(fee > 0) || !(cash > 0)) return 0;
  const afterRent = cash + Math.max(0, creditApplied) - Math.max(0, rentBalance);
  return Math.max(0, Math.round(Math.min(fee, cash, afterRent) * 100) / 100);
}
