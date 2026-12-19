import { describe, expect, it } from 'vitest';
import { importedSubjectProperty, subjectPropertyFields } from './mismoSubjectProperty';

const subject = {
  subjectCount: 1, addressCount: 1, loanNumber: '00123456',
  street: '123 Main St', unit: '4', city: 'Irvine', state: 'ca', zip: '92614',
};

describe('Pre-Processing MISMO subject property', () => {
  it('adds only the formatted address to the matching submission', () => {
    const imported = importedSubjectProperty(subject);
    expect(subjectPropertyFields(imported, ' 00123456 ')).toEqual({
      subjectPropertyAddress: '123 Main St, Unit 4, Irvine, CA 92614',
    });
    expect(subjectPropertyFields(imported, '123456')).toEqual({});
    expect(subjectPropertyFields(imported, '00123457')).toEqual({});
    expect(subjectPropertyFields(null, '00123456')).toEqual({});
  });

  it('preserves a supplied apartment label and formats ZIP+4', () => {
    expect(importedSubjectProperty({ ...subject, unit: 'Apt 4', zip: '926141234' })?.address)
      .toBe('123 Main St, Apt 4, Irvine, CA 92614-1234');
    expect(importedSubjectProperty({ ...subject, unit: '' })?.address)
      .toBe('123 Main St, Irvine, CA 92614');
  });

  it.each([
    { subjectCount: 0 }, { subjectCount: 2 }, { addressCount: 2 },
    { loanNumber: '' }, { street: 'TBD' }, { city: '' }, { state: '' }, { zip: 'invalid' },
  ])('omits missing or ambiguous subject data %j without blocking submission', override => {
    const imported = importedSubjectProperty({ ...subject, ...override });
    expect(imported).toBeNull();
    expect(subjectPropertyFields(imported, subject.loanNumber)).toEqual({});
  });
});
