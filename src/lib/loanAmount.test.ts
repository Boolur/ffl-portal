import { describe, expect, it } from 'vitest';
import { parseLoanAmount } from './loanAmount';

describe('loan amount input', () => {
  it.each([
    ['125000.50', '125000.50'],
    ['125,000.50', '125000.50'],
    ['$125,000.50', '125000.50'],
    ['$125000', '125000'],
    ['  $ 1,234,567.8  ', '1234567.8'],
    ['0001.01', '1.01'],
    ['0.01', '0.01'],
    ['$9,999,999,999.99', '9999999999.99'],
    [125000.5, '125000.5'],
  ])('preserves the amount for %s', (raw, value) => {
    expect(parseLoanAmount(raw)).toEqual({ success: true, value });
  });

  it.each([
    '', '  ', undefined, null, false, ['5'], {}, '0', '$0.00', '-1', '($10)',
    '1e6', '0x12', 'NaN', Infinity, '1,00', '1,2,3', ',123', '1234,567',
    '12 345', '1$2', '$$100', '125.123', '1.2.3', '$1,000 USD', '10,000,000,000',
  ])('rejects %j with a field-specific error', (raw) => {
    expect(parseLoanAmount(raw)).toMatchObject({ success: false, error: expect.stringContaining('Loan Amount') });
  });
});
