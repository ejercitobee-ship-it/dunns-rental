import { describe, it, expect } from 'vitest';
import {
  inDateRange, periodToDateRange, isCapitalExpense,
  rentCollected, otherIncome, totalIncome, totalExpenses, netIncome,
  sumExpenses, propertyFinancials, maintenanceCosts,
} from './financials';
import type { Expense, Income, RentPayment, Lease, Property, MaintenanceRequest, ExpenseCategory } from '../types';

// ── factories ─────────────────────────────────────────────────────────
const expense = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', propertyId: 'P1', category: 'maintenance' as ExpenseCategory, amount: 100,
  date: '2026-03-10', description: '', isRecurring: false, ...over,
});
const income = (over: Partial<Income> = {}): Income => ({
  id: 'i1', propertyId: 'P1', source: 'other', amount: 100, date: '2026-03-10', description: '', ...over,
});
const payment = (over: Partial<RentPayment> = {}): RentPayment => ({
  id: 'p1', leaseId: 'L1', amount: 1000, status: 'paid', month: 3, year: 2026, ...over,
});
const maint = (over: Partial<MaintenanceRequest> = {}): MaintenanceRequest => ({
  id: 'm1', title: 't', priority: 'medium', status: 'completed', cost: 100, ...over,
});

describe('inDateRange', () => {
  it('includes the boundaries (inclusive)', () => {
    expect(inDateRange('2026-01-01', { from: '2026-01-01', to: '2026-12-31' })).toBe(true);
    expect(inDateRange('2026-12-31', { from: '2026-01-01', to: '2026-12-31' })).toBe(true);
  });
  it('excludes dates outside the range', () => {
    expect(inDateRange('2025-12-31', { from: '2026-01-01' })).toBe(false);
    expect(inDateRange('2027-01-01', { to: '2026-12-31' })).toBe(false);
  });
  it('an empty date is never in range', () => {
    expect(inDateRange('', { from: '2026-01-01' })).toBe(false);
  });
});

describe('periodToDateRange', () => {
  it('spans a full year', () => {
    expect(periodToDateRange('year', 2026)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
  it('spans Q1 and Q4 with correct end days', () => {
    expect(periodToDateRange('quarter', 2026, 1)).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(periodToDateRange('quarter', 2026, 4)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  });
  it('spans a month, handling February length', () => {
    expect(periodToDateRange('month', 2026, undefined, 2)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodToDateRange('month', 2024, undefined, 2)).toEqual({ from: '2024-02-01', to: '2024-02-29' }); // leap year
  });
});

describe('isCapitalExpense', () => {
  it('honours an explicit expenseType over everything else', () => {
    expect(isCapitalExpense(expense({ expenseType: 'capital', category: 'taxes' as ExpenseCategory, amount: 5 }))).toBe(true);
    expect(isCapitalExpense(expense({ expenseType: 'operating', category: 'capital_improvements' as ExpenseCategory, amount: 9999 }))).toBe(false);
  });
  it('treats an expense linked to a capital project as capital', () => {
    expect(isCapitalExpense(expense({ capitalProjectId: 'proj1', amount: 5 }))).toBe(true);
  });
  it('never treats an always-operating category as capital', () => {
    expect(isCapitalExpense(expense({ category: 'mortgage' as ExpenseCategory, amount: 100000 }))).toBe(false);
  });
  it('treats explicit capital-improvement categories as capital', () => {
    expect(isCapitalExpense(expense({ category: 'capital_improvements' as ExpenseCategory, amount: 1 }))).toBe(true);
  });
  it('falls back to the $2,500 de minimis threshold for legacy eligible rows', () => {
    expect(isCapitalExpense(expense({ category: 'maintenance' as ExpenseCategory, amount: 3000 }))).toBe(true);
    expect(isCapitalExpense(expense({ category: 'maintenance' as ExpenseCategory, amount: 2000 }))).toBe(false);
  });
});

describe('income totals', () => {
  it('rentCollected counts only paid payments, within the range by month/year', () => {
    const payments = [
      payment({ id: 'a', amount: 1000, status: 'paid', month: 3, year: 2026 }),
      payment({ id: 'b', amount: 999, status: 'pending', month: 3, year: 2026 }),
      payment({ id: 'c', amount: 500, status: 'paid', month: 6, year: 2025 }),
    ];
    expect(rentCollected(payments)).toBe(1500);
    expect(rentCollected(payments, periodToDateRange('year', 2026))).toBe(1000);
  });
  it('otherIncome excludes deposits received but keeps deposit_retained', () => {
    const incomes = [
      income({ id: '1', source: 'parking_fee', amount: 50 }),
      income({ id: '2', source: 'deposit', amount: 2000 }),         // excluded (liability)
      income({ id: '3', source: 'deposit_retained', amount: 300 }), // kept (taxable)
    ];
    expect(otherIncome(incomes)).toBe(350);
  });
  it('totalIncome = rent + other; netIncome subtracts expenses', () => {
    const payments = [payment({ amount: 1000 })];
    const incomes = [income({ source: 'parking_fee', amount: 100 })];
    const expenses = [expense({ amount: 400 })];
    expect(totalIncome(payments, incomes)).toBe(1100);
    expect(totalExpenses(expenses)).toBe(400);
    expect(netIncome(payments, incomes, expenses)).toBe(700);
  });
});

describe('propertyFinancials', () => {
  const property = { id: 'P1', name: 'Prairie' } as unknown as Property;
  const leases = [
    { id: 'L1', propertyId: 'P1' } as unknown as Lease,
    { id: 'L2', propertyId: 'P2' } as unknown as Lease,
  ];
  const payments = [
    payment({ id: 'r1', leaseId: 'L1', amount: 1000, status: 'paid' }),
    payment({ id: 'r2', leaseId: 'L2', amount: 500, status: 'paid' }),   // other property
    payment({ id: 'r3', leaseId: 'L1', amount: 999, status: 'pending' }), // not collected
  ];
  const incomes = [
    income({ id: 'i1', propertyId: 'P1', source: 'parking_fee', amount: 100 }),
    income({ id: 'i2', propertyId: 'P1', source: 'deposit', amount: 2000 }), // excluded
    income({ id: 'i3', propertyId: 'P2', source: 'other', amount: 300 }),    // other property
  ];
  const expenses = [
    expense({ id: 'x1', propertyId: 'P1', category: 'maintenance' as ExpenseCategory, amount: 200 }),
    expense({ id: 'x2', propertyId: 'P1', category: 'capital_improvements' as ExpenseCategory, amount: 5000 }),
    expense({ id: 'x3', propertyId: 'P1', category: 'mortgage' as ExpenseCategory, amount: 800 }),
    expense({ id: 'x4', propertyId: 'P1', category: 'hoa' as ExpenseCategory, amount: 150 }),
    expense({ id: 'x5', propertyId: 'P1', category: 'taxes' as ExpenseCategory, amount: 300 }),
    expense({ id: 'x6', propertyId: 'P1', category: 'insurance' as ExpenseCategory, amount: 250 }),
    expense({ id: 'x7', propertyId: 'P2', category: 'maintenance' as ExpenseCategory, amount: 999 }), // other property
  ];

  const f = propertyFinancials(property, leases, payments, incomes, expenses);

  it('scopes income to the property and counts only collected rent', () => {
    expect(f.grossRentalIncome).toBe(1000);
    expect(f.otherIncome).toBe(100);
    expect(f.totalIncome).toBe(1100);
  });
  it('rolls up expenses by category and excludes other properties', () => {
    expect(f.capitalImprovements).toBe(5000);
    expect(f.maintenanceExpenses).toBe(200);
    expect(f.hoaExpenses).toBe(150);
    expect(f.taxExpenses).toBe(300);
    expect(f.insuranceExpenses).toBe(250);
    expect(f.totalExpenses).toBe(6700);
  });
  it('NOI excludes capital improvements and mortgage; net profit includes everything', () => {
    // operating = 6700 - 5000 capital - 800 mortgage = 900; NOI = 1100 - 900 = 200
    expect(f.noi).toBe(200);
    expect(f.netProfit).toBe(1100 - 6700);
  });
});

describe('maintenanceCosts', () => {
  const requests = [
    maint({ id: 'm1', cost: 100, propertyId: 'P1', vendor: 'Joe', category: 'plumbing', resolvedDate: '2026-03-10' }),
    maint({ id: 'm2', cost: 500, status: 'cancelled', propertyId: 'P1', resolvedDate: '2026-03-10' }), // cancelled
    maint({ id: 'm3', cost: 0, propertyId: 'P1', resolvedDate: '2026-03-10' }),                        // no cost
    maint({ id: 'm4', cost: 50, propertyId: 'P1', vendor: 'Joe', reportedDate: '2026-03-15' }),        // uses reportedDate
    maint({ id: 'm5', cost: 200, propertyId: 'P2', vendor: 'Ann', category: 'electrical', resolvedDate: '2025-12-01' }),
  ];

  it('ignores cancelled and zero-cost jobs, and groups by property/vendor/category', () => {
    const summary = maintenanceCosts(requests, periodToDateRange('year', 2026));
    expect(summary.totalCost).toBe(150);          // m1 + m4
    expect(summary.byProperty.P1).toBe(150);
    expect(summary.byVendor.Joe).toBe(150);
    expect(summary.byCategory.plumbing).toBe(100);
    expect(summary.byCategory.general).toBe(50);  // m4 has no category
  });
  it('with no range, includes every non-cancelled job with a cost', () => {
    expect(maintenanceCosts(requests).totalCost).toBe(350); // m1 + m4 + m5
  });
});

describe('sumExpenses', () => {
  it('sums with and without a filter', () => {
    const list = [expense({ amount: 100 }), expense({ amount: 250, category: 'hoa' as ExpenseCategory })];
    expect(sumExpenses(list)).toBe(350);
    expect(sumExpenses(list, e => e.category === 'hoa')).toBe(250);
  });
});
