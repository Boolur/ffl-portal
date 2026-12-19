import { normalizeProcessingProperty } from './processingBorrowerDetails';

export type ImportedSubjectProperty = { loanNumber: string; address: string };

// Use only a single explicit subject. The Processing parser also supports a
// generic PROPERTY fallback, which may describe a different property.
export function importedSubjectProperty(input: {
  loanNumber: string;
  subjectCount: number;
  addressCount: number;
  street: string;
  unit: string;
  city: string;
  state: string;
  zip: string;
}): ImportedSubjectProperty | null {
  const loanNumber = input.loanNumber.trim();
  if (!loanNumber || input.subjectCount !== 1 || input.addressCount > 1) return null;
  const property = normalizeProcessingProperty(input);
  if (!property.success || /^(?:tbd|unknown|n\/?a)$/i.test(property.street)) return null;
  const { street, unit, city, state, zip } = property;
  const unitLabel = unit && !/^(?:#|(?:unit|apt|apartment|suite|ste)\b)/i.test(unit) ? `Unit ${unit}` : unit;
  return {
    loanNumber,
    address: [street, unitLabel, city, `${state} ${zip}`].filter(Boolean).join(', '),
  };
}

export function subjectPropertyFields(imported: ImportedSubjectProperty | null, loanNumber: string) {
  return imported && imported.loanNumber === loanNumber.trim()
    ? { subjectPropertyAddress: imported.address }
    : {};
}
