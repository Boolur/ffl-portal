type LoanAmountResult =
  | { success: true; value: string }
  | { success: false; error: string };

// Validate grouping before removing punctuation. Keep exact decimal text for
// both Prisma's Decimal(12, 2) column and the task's submission data.
export function parseLoanAmount(input: unknown): LoanAmountResult {
  const raw = typeof input === 'string' || typeof input === 'number' ? String(input).trim() : '';
  if (!raw) return { success: false, error: 'Loan Amount is required.' };

  const match = /^(?:\$\s*)?(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) {
    return {
      success: false,
      error: 'Enter a valid Loan Amount with up to two decimal places, such as $125,000.50 or 125000.50.',
    };
  }

  const dollars = match[1].replace(/,/g, '').replace(/^0+(?=\d)/, '');
  const cents = match[2] ?? '';
  if (dollars.length > 10) {
    return { success: false, error: 'Loan Amount cannot exceed $9,999,999,999.99.' };
  }
  if (dollars === '0' && !/[1-9]/.test(cents)) {
    return { success: false, error: 'Loan Amount must be greater than $0.' };
  }
  return { success: true, value: cents ? dollars + '.' + cents : dollars };
}
