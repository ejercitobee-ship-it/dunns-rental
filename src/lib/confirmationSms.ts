import { formatCurrency, formatMonthYear } from './utils';
import type { PaymentMethod } from '../types';

/**
 * Builds the plain-text payment-confirmation message the office sends to a
 * tenant by SMS through Google Voice. Google Voice is not wired into the app,
 * so this only composes the text; a person copies it and sends it by hand.
 *
 * Pure and deterministic: the same payment facts always produce the same
 * message, so it is unit-tested against the real examples the office sends.
 */

/** One month the payment was applied to. */
export interface SmsAppliedMonth {
  month: number;
  year: number;
  amount: number;
  /** True when this allocation cleared that month's balance in full. */
  clearedMonth: boolean;
}

/** One month the tenant still owes after this payment. */
export interface SmsRemainingMonth {
  month: number;
  year: number;
  balance: number;
}

export interface ConfirmationInput {
  /** Display names of the payer(s): preferred name, else first name. */
  names: string[];
  /** Cash received in this payment (not any credit applied). */
  amount: number;
  method: PaymentMethod;
  /** What the payment was applied to. At least one entry. */
  applied: SmsAppliedMonth[];
  /** Months still owed after this payment. Empty means fully caught up. */
  remaining: SmsRemainingMonth[];
  /** Part of this payment that paid a late fee (0 or omitted for none). */
  lateFeePaid?: number;
  /** Portal domain shown in the message. */
  portalDomain?: string;
}

const METHOD_LABEL: Record<PaymentMethod, string> = {
  check: 'Check',
  money_order: 'Money Order',
  zelle: 'Zelle',
  venmo: 'Venmo',
  cash: 'Cash',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
  other: 'your payment method',
};

/** Join names the way a person would: "A", "A and B", "A, B, and C". */
function joinNames(names: string[]): string {
  const clean = names.map(n => n.trim()).filter(Boolean);
  if (clean.length === 0) return 'there';
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(', ')}, and ${clean[clean.length - 1]}`;
}

/** The "recorded toward ..." clause describing where the money went. */
function appliedClause(applied: SmsAppliedMonth[]): string {
  if (applied.length === 0) return 'your account';
  if (applied.length === 1) {
    const a = applied[0];
    const period = formatMonthYear(a.month, a.year);
    return a.clearedMonth ? `your ${period} rent` : `your ${period} rent (a partial payment)`;
  }
  const phrases = applied.map(a => {
    const period = formatMonthYear(a.month, a.year);
    const lead = a.clearedMonth ? 'payment in full for' : 'a partial payment for';
    return `${lead} ${period} (${formatCurrency(a.amount)})`;
  });
  if (phrases.length === 2) return `${phrases[0]} and ${phrases[1]}`;
  return `${phrases.slice(0, -1).join(', ')}, and ${phrases[phrases.length - 1]}`;
}

/** The arrears sentence, or empty when the tenant is caught up. */
function remainingClause(remaining: SmsRemainingMonth[]): string {
  const owed = remaining.filter(r => r.balance > 0.005);
  if (owed.length === 0) return '';
  const total = owed.reduce((s, r) => s + r.balance, 0);
  const count = owed.length === 1 ? '1 month' : `${owed.length} months`;
  const list = owed.map(r => `${formatMonthYear(r.month, r.year)} · ${formatCurrency(r.balance)}`).join(', ');
  return ` Your remaining balance is ${formatCurrency(total)} across ${count} (${list}).`;
}

export function buildConfirmationSms(input: ConfirmationInput): string {
  const { names, amount, method, applied, remaining, lateFeePaid = 0, portalDomain = 'mhdunnproperty.net' } = input;
  const greeting = `Hi ${joinNames(names)},`;
  const methodLabel = METHOD_LABEL[method] || 'your payment method';
  const feeBit = lateFeePaid > 0.005 ? `your late fee of ${formatCurrency(lateFeePaid)}` : '';
  const target = applied.length === 0 && feeBit
    ? feeBit
    : feeBit ? `${appliedClause(applied)} and ${feeBit}` : appliedClause(applied);
  const confirm =
    `This is to confirm that we received your ${feeBit && applied.length === 0 ? 'late fee' : 'rent'} payment of ${formatCurrency(amount)} via ${methodLabel}, ` +
    `which has been recorded toward ${target}.`;
  const arrears = remainingClause(remaining);
  const portal =
    `Your payment receipt is now available in your Tenant Portal at ${portalDomain}, ` +
    `where you can also view your rental payment history and account information.`;
  const caughtUp = remaining.filter(r => r.balance > 0.005).length === 0;
  const closing = caughtUp
    ? 'Thank you for your payment, and thank you for being a valued tenant! If you have any questions, please feel free to message us here.'
    : 'Thank you for your payment! If you have any questions, please feel free to message us here.';

  return `${greeting} ${confirm}${arrears}\n\n${portal}\n\n${closing}`;
}
