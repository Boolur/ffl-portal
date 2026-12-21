'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Loader2, FileText, Upload, CheckCircle, Building2, Handshake, UserCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { createPlusOneSubmission, createSubmissionTask } from '@/app/actions/taskActions';
import { createTaskAttachmentUploadUrl, finalizeTaskAttachment } from '@/app/actions/attachmentActions';
import { PAYROLL_LENDER_OPTIONS } from '@/lib/payrollLenderOptions';
import { parseLoanAmount } from '@/lib/loanAmount';
import { normalizeProcessingZip } from '@/lib/processingBorrowerDetails';
import { selectMismoAriveLoanNumber } from '@/lib/mismoAriveLoanNumber';
import { importedSubjectProperty, subjectPropertyFields, type ImportedSubjectProperty } from '@/lib/mismoSubjectProperty';
import { leadershipApplicantContact, leadershipApplicants, leadershipDocumentIdentity, leadershipOriginatorEmail, readLeadershipMismoExport, sameLeadershipDocumentLoan } from '@/lib/leadershipMismoExport';
import {
  PROCESSING_ASSIGNMENT_THIRD_PARTY,
  PROCESSING_METHOD_IN_HOUSE,
  PROCESSING_METHOD_OPTIONS,
  PROCESSING_METHOD_SELF_PROCESSED,
  PROCESSING_METHOD_THIRD_PARTY,
  getProcessingAssignmentOptionsForMethod,
  getProcessingAssignmentLabel,
  getProcessingMethodLabel,
  type ProcessingMethod,
} from '@/lib/processingRouting';
import { useProcessingAssignmentOptions } from '@/hooks/useProcessingAssignmentOptions';
import { TaskAttachmentPurpose } from '@prisma/client';
import { initialPilotPackage, pilotSubmissionError, type PilotPackage } from '@/lib/submissionPilot';
import { createLeadershipTestSubmission, resolveLeadershipMismoOfficer } from '@/app/actions/taskActions';
import { ProcessingDocumentsStep } from './ProcessingDocumentsStep';
import { LeadershipSubmissionStage, SubmissionNumberFeedback, useLeadershipSubmissionNumber, useLeadershipSubmissionStage } from './LeadershipSubmissionStage';

type NewTaskModalProps = {
  livePipelineSubmission?: boolean;
  leadershipTest?: boolean;
  submittingOfficer?: { id: string; name: string };
  open: boolean;
  onClose: () => void;
  isLoanOfficerAssistant?: boolean;
  loanOfficerOptions?: Array<{
    id: string;
    name: string;
  }>;
  lenderOptions?: Array<{
    id: string;
    name: string;
  }>;
  initialType?: SubmissionType;
  disclosureEnabled?: boolean;
  qcEnabled?: boolean;
  shortcutPrefill?: {
    loanId: string;
    target: 'DISCLOSURES' | 'QC';
    data: Record<string, unknown>;
  } | null;
  onSubmissionSuccess?: () => void;
};

type SubmissionType = 'PLUS_ONE' | 'DISCLOSURES' | 'QC';
type SubmissionStep = 1 | 2 | 3 | 4;

const investorOptions = [
  'UWM',
  'Kind',
  'EPM',
  'Sun West',
  'Aven',
  'Button',
  'Freedom',
  'Loan United',
  'PennyMac',
  'Figure',
  'NFTY',
  'Spring EQ',
];
const investorOptionSet = new Set(investorOptions.map((option) => option.trim().toUpperCase()));
const qcInvestorOptions = [...investorOptions, 'Other'];
const qcInvestorOptionSet = new Set(qcInvestorOptions.map((option) => option.trim().toUpperCase()));
const buttonPricingOptions = [
  'Max Comp',
  'Max Comp 2',
  '3.0% Comp',
  'Default',
  'Buydown 1',
  'Buydown 2',
  'Buydown 3',
];
const loanTypeOptions = ['Conventional', 'FHA', 'VA', 'Heloc', 'Heloan', 'Non QM', 'Reverse'];
const leadSourceOptions = ['Lead Buy', 'Mailer', 'Warm Transfer', 'Return Client', 'Self Generated'];
const leadVendorOptions = ['Lending Tree', 'Freerate Update', 'Lead Point'];
const SECONDARY_LO_NA_VALUE = '__NA__';

function initializePrefilledForm<T extends Record<string, string | boolean>>(
  defaults: T,
  prefill?: Record<string, unknown>,
): T {
  if (!prefill) return defaults;
  const result = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    const value = prefill[String(key)];
    if (value === undefined || value === null) continue;
    if (typeof defaults[key] === 'boolean') {
      result[key] = Boolean(value) as T[keyof T];
    } else if (key === 'appraisalNeeded' && typeof value === 'boolean') {
      result[key] = (value ? 'Yes' : 'No') as T[keyof T];
    } else {
      result[key] = String(value) as T[keyof T];
    }
  }
  return result;
}

function isValidQcInvestorValue(value: string | null | undefined) {
  const normalized = String(value ?? '').trim().toUpperCase();
  return normalized.length > 0 && qcInvestorOptionSet.has(normalized);
}

export function NewTaskModal({
  open,
  livePipelineSubmission = false,
  onClose,
  isLoanOfficerAssistant = false,
  loanOfficerOptions = [],
  initialType = 'DISCLOSURES',
  disclosureEnabled = true,
  qcEnabled = false,
  shortcutPrefill = null,
  onSubmissionSuccess,
  leadershipTest = false,
  submittingOfficer,
}: NewTaskModalProps) {
  const documentPilot = leadershipTest;
  const [documentUploadBusy, setDocumentUploadBusy] = useState(false);
  const resolveAvailableType = useCallback(
    (requestedType: SubmissionType): SubmissionType => {
      if (requestedType === 'PLUS_ONE') return 'PLUS_ONE';
      if (requestedType === 'QC') {
        if (qcEnabled) return 'QC';
        return disclosureEnabled ? 'DISCLOSURES' : 'QC';
      }
      if (disclosureEnabled) return 'DISCLOSURES';
      return qcEnabled ? 'QC' : 'DISCLOSURES';
    },
    [disclosureEnabled, qcEnabled]
  );
  const [type, setType] = useState<SubmissionType>(
    resolveAvailableType(initialType)
  );
  const [currentStep, setCurrentStep] = useState<SubmissionStep>(1);
  const [submissionOverlay, setSubmissionOverlay] = useState<
    null | 'submitting' | 'success'
  >(null);
  const router = useRouter();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const handleClose = useCallback(() => {
    if (submissionOverlay || documentUploadBusy) return;
    setType(resolveAvailableType('DISCLOSURES'));
    setCurrentStep(shortcutPrefill ? 2 : 1);
    onClose();
  }, [onClose, resolveAvailableType, shortcutPrefill, submissionOverlay, documentUploadBusy]);

  useEffect(() => {
    if (!open) return;

    const timeout = window.setTimeout(() => {
      setType(resolveAvailableType(initialType));
      setCurrentStep(shortcutPrefill ? 2 : 1);
      setSubmissionOverlay(null);

      closeButtonRef.current?.focus();
    }, 0);

    return () => window.clearTimeout(timeout);
  }, [open, initialType, resolveAvailableType, shortcutPrefill]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (submissionOverlay) return;
      if (event.key === 'Escape') {
        handleClose();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleClose, submissionOverlay]);

  useEffect(() => {
    if (submissionOverlay !== 'success') return;
    const timeout = window.setTimeout(() => {
      setSubmissionOverlay(null);
      setType(resolveAvailableType('DISCLOSURES'));
      setCurrentStep(1);
      onSubmissionSuccess?.();
      onClose();
      router.refresh();
    }, 1500);
    return () => window.clearTimeout(timeout);
  }, [submissionOverlay, onClose, onSubmissionSuccess, router, resolveAvailableType]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center">
      <div
        className="absolute inset-0 bg-slate-900/30 backdrop-blur-sm"
        onClick={submissionOverlay ? undefined : handleClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full max-w-3xl bg-white rounded-2xl shadow-xl border border-slate-200 p-6 max-h-[85vh] overflow-hidden flex flex-col"
      >
        {submissionOverlay && (
          <div className="absolute inset-0 z-50 flex flex-col items-center justify-center rounded-2xl bg-white/90 backdrop-blur-sm">
            {submissionOverlay === 'submitting' ? (
              <>
                <Loader2 className={`h-12 w-12 animate-spin ${
                  type === 'PLUS_ONE'
                    ? 'text-emerald-500'
                    : type === 'QC'
                    ? 'text-violet-600'
                    : 'text-blue-600'
                }`} />
                <p className="mt-4 text-lg font-semibold text-slate-700">
                  Submitting your request&hellip;
                </p>
              </>
            ) : (
              <>
                <CheckCircle className="h-14 w-14 text-emerald-500" />
                <p className="mt-4 text-lg font-semibold text-slate-700">
                  Submitted successfully!
                </p>
              </>
            )}
          </div>
        )}
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">{leadershipTest ? 'Test submission to Processing' : 'New Task Submission'}</h2>
            {livePipelineSubmission && !leadershipTest && (
              <p className="mt-1 text-sm font-semibold text-amber-800">Live submission · Submitting creates a real task for this loan.</p>
            )}
            <p className="text-sm text-slate-500 mt-1">
              Complete each step to submit your {
                type === 'PLUS_ONE'
                  ? '+1'
                  : type === 'QC'
                  ? 'Processing'
                  : 'Disclosure'
              } request.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            className="app-icon-btn"
            onClick={handleClose}
            disabled={!!submissionOverlay || documentUploadBusy}
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-6">
          <SubmissionProgress
            type={type}
            currentStep={currentStep}
            totalSteps={type === 'QC' ? documentPilot ? 4 : 3 : 2}
            onStepRequest={(step) => {
              if (!submissionOverlay && !documentUploadBusy && step <= currentStep && (!shortcutPrefill || step >= 2)) {
                setCurrentStep(step as SubmissionStep);
              }
            }}
          />
        </div>

        <div className="mt-6 overflow-y-auto pr-1">
          {type === 'PLUS_ONE' ? (
            <PlusOneForm
              isLoanOfficerAssistant={isLoanOfficerAssistant}
              loanOfficerOptions={loanOfficerOptions}
              onStepChange={setCurrentStep}
              currentStep={currentStep}
              onSubmissionOverlay={setSubmissionOverlay}
              onSubmitted={() => {
                setSubmissionOverlay('success');
              }}
            />
          ) : type === 'DISCLOSURES' ? (
            <DisclosuresForm
              key={`disclosures-${shortcutPrefill?.loanId || 'new'}`}
              isLoanOfficerAssistant={isLoanOfficerAssistant}
              loanOfficerOptions={loanOfficerOptions}
              sourceLoanId={shortcutPrefill?.loanId}
              initialPrefill={shortcutPrefill?.data}
              onStepChange={setCurrentStep}
              currentStep={currentStep}
              onSubmissionOverlay={setSubmissionOverlay}
              onSubmitted={() => {
                setSubmissionOverlay('success');
              }}
            />
          ) : (
            <QcForm
              key={`qc-${documentPilot ? 'pilot' : 'standard'}-${shortcutPrefill?.loanId || 'new'}`}
              documentPilot={documentPilot}
              submittingOfficer={documentPilot ? submittingOfficer : undefined}
              onDocumentUploadBusy={setDocumentUploadBusy}
              isLoanOfficerAssistant={isLoanOfficerAssistant}
              loanOfficerOptions={loanOfficerOptions}
              sourceLoanId={shortcutPrefill?.loanId}
              initialPrefill={shortcutPrefill?.data}
              onStepChange={setCurrentStep}
              currentStep={currentStep}
              onSubmissionOverlay={setSubmissionOverlay}
              onSubmitted={() => {
                setSubmissionOverlay('success');
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

type MismoPrefill = {
  subjectProperty?: ImportedSubjectProperty | null;
  leadershipExportGuid?: string;
  leadershipOfficerEmail?: string;
  loanOfficer?: string;
  borrowerFirstName?: string;
  borrowerLastName?: string;
  borrowerPhone?: string;
  borrowerEmail?: string;
  coBorrowerFirstName?: string;
  coBorrowerLastName?: string;
  coBorrowerPhone?: string;
  coBorrowerEmail?: string;
  hasMultipleBorrowers?: boolean;
  arriveLoanNumber?: string;
  channel?: string;
  investor?: string;
  loanType?: string;
  loanProgram?: string;
  loanAmount?: string;
  propertyStreet?: string;
  propertyUnit?: string;
  propertyCity?: string;
  propertyState?: string;
  propertyZip?: string;
  propertyOccupancy?: string;
  homeValue?: string;
  employerName?: string;
  employerAddress?: string;
  employerDurationLineOfWork?: string;
  yearBuiltProperty?: string;
  yearAquired?: string;
  mannerInWhichTitleWillBeHeld?: string;
  creditReportNotesExp?: string;
  creditReportNotesEqf?: string;
  creditReportNotesTui?: string;
  incomeProfile?: MismoIncomeProfile;
};

type MismoIncomeProfile = {
  hasAnyIncomeItems: boolean;
  hasEmploymentIncome: boolean;
  hasNonEmploymentIncome: boolean;
  employmentFieldsRequired: boolean;
  isVaIrrrl: boolean;
};

const processingMismoFields = [
  'borrowerFirstName', 'borrowerLastName', 'borrowerPhone', 'borrowerEmail',
  'coBorrowerFirstName', 'coBorrowerLastName', 'coBorrowerPhone', 'coBorrowerEmail',
  'channel', 'investor', 'loanType', 'loanProgram', 'loanAmount',
  'propertyStreet', 'propertyUnit', 'propertyCity', 'propertyState', 'propertyZip', 'propertyOccupancy',
  'homeValue', 'yearBuiltProperty', 'yearAquired', 'mannerInWhichTitleWillBeHeld',
  'creditReportNotesExp', 'creditReportNotesEqf', 'creditReportNotesTui',
] as const satisfies readonly (keyof MismoPrefill)[];

const DEFAULT_MISMO_INCOME_PROFILE: MismoIncomeProfile = {
  hasAnyIncomeItems: false,
  hasEmploymentIncome: false,
  hasNonEmploymentIncome: false,
  employmentFieldsRequired: true,
  isVaIrrrl: false,
};

function isMismoValidationErrorMessage(message: string) {
  const trimmed = message.trim();
  return (
    trimmed.startsWith('MISMO is missing required fields:') ||
    trimmed.startsWith('Borrower Phone and Borrower Email are required from MISMO') ||
    trimmed.startsWith("You cant have the Borrower and Co borrower's emails match for Button.")
  );
}

function parseMismoXml(xmlText: string, sourceFilename?: string, leadershipTest = false, retainSubject = false): MismoPrefill {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Invalid XML');
  }

  const getText = (parent: Element | Document | null, localName: string) => {
    if (!parent) return '';
    const el = parent.getElementsByTagNameNS('*', localName)[0];
    return el?.textContent?.trim() ?? '';
  };

  const getTextFromElement = (el: Element | null, localName: string) => {
    if (!el) return '';
    const node = el.getElementsByTagNameNS('*', localName)[0];
    return node?.textContent?.trim() ?? '';
  };

  const getFirstText = (parent: Element | Document | null, localNames: string[]) => {
    for (const localName of localNames) {
      const value = getText(parent, localName);
      if (value) return value;
    }
    return '';
  };

  const parseBooleanText = (value: string) => {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
    return null;
  };

  const findPartyByRole = (roleType: string) => {
    const parties = Array.from(doc.getElementsByTagNameNS('*', 'PARTY'));
    for (const party of parties) {
      const roleTypes = Array.from(party.getElementsByTagNameNS('*', 'PartyRoleType')).map(
        (n) => n.textContent?.trim()
      );
      if (roleTypes.includes(roleType)) return party;
    }
    return null;
  };

  const findPartiesByRole = (roleType: string) => {
    const parties = Array.from(doc.getElementsByTagNameNS('*', 'PARTY'));
    return parties.filter((party) => {
      const roleTypes = Array.from(party.getElementsByTagNameNS('*', 'PartyRoleType')).map((n) =>
        n.textContent?.trim()
      );
      return roleTypes.includes(roleType);
    });
  };

  const borrowerParties = findPartiesByRole('Borrower');
  const applicants = leadershipTest ? leadershipApplicants(borrowerParties) : null;
  const borrowerParty = applicants ? applicants.primaryParty : borrowerParties[0] ?? null;
  const primaryContact = applicants ? leadershipApplicantContact(borrowerParty) : null;
  const loanOriginatorParty = findPartyByRole('LoanOriginator');
  const employerParty = findPartyByRole('Employer');
  const primaryEmployer =
    doc.getElementsByTagNameNS('*', 'EMPLOYER')[0] ?? null;
  const primaryEmployment =
    doc.getElementsByTagNameNS('*', 'EMPLOYMENT')[0] ?? null;

  const nonEmploymentIncomeTypes = new Set([
    'ALIMONY',
    'ANNUITY',
    'CHILDSUPPORT',
    'DISABILITY',
    'INTERESTANDDIVIDENDS',
    'MILITARYENTITLEMENT',
    'MORTGAGECREDITCERTIFICATE',
    'NOTESRECEIVABLE',
    'PENSION',
    'PUBLICASSISTANCE',
    'RETIREMENT',
    'ROYALTYPAYMENTS',
    'SOCIALSECURITY',
    'TRUST',
    'UNEMPLOYMENT',
    'VABENEFITSNONEDUCATIONAL',
    'VABENEFITSEDUCATIONAL',
  ]);

  const employmentIncomeTypes = new Set([
    'BASE',
    'BONUS',
    'COMMISSION',
    'EMPLOYMENT',
    'MILITARYBASEPAY',
    'OTHER',
    'OVERTIME',
    'SELFEMPLOYED',
    'TIPINCOME',
    'WAGES',
  ]);

  const irrrlMortgageType = getText(doc, 'MortgageType').trim().toUpperCase();
  const irrrlGovernmentRefinanceType = getText(doc, 'GovernmentRefinanceType')
    .trim()
    .toUpperCase();
  const irrrlRefinancePrimaryPurposeType = getText(doc, 'RefinancePrimaryPurposeType')
    .trim()
    .toUpperCase();
  const isVaIrrrl =
    irrrlMortgageType === 'VA' &&
    (irrrlGovernmentRefinanceType === 'INTERESTRATEREDUCTIONREFINANCELOAN' ||
      irrrlRefinancePrimaryPurposeType === 'INTERESTRATEREDUCTION');

  let incomeItemCount = 0;
  let hasEmploymentIncome = false;
  let hasNonEmploymentIncome = false;
  for (const party of borrowerParties) {
    const incomeDetails = Array.from(
      party.getElementsByTagNameNS('*', 'CURRENT_INCOME_ITEM_DETAIL')
    );
    for (const detail of incomeDetails) {
      incomeItemCount += 1;
      const employmentIndicator = parseBooleanText(
        getTextFromElement(detail, 'EmploymentIncomeIndicator')
      );
      const incomeType = getTextFromElement(detail, 'IncomeType');
      const incomeTypeNormalized = incomeType.trim().toUpperCase();

      let isEmploymentIncome = true;
      if (employmentIndicator === true) {
        isEmploymentIncome = true;
      } else if (employmentIndicator === false) {
        isEmploymentIncome = false;
      } else if (incomeTypeNormalized && nonEmploymentIncomeTypes.has(incomeTypeNormalized)) {
        isEmploymentIncome = false;
      } else if (incomeTypeNormalized && employmentIncomeTypes.has(incomeTypeNormalized)) {
        isEmploymentIncome = true;
      }

      if (isEmploymentIncome) {
        hasEmploymentIncome = true;
      } else {
        hasNonEmploymentIncome = true;
      }
    }
  }
  const hasAnyIncomeItems = incomeItemCount > 0;
  const incomeProfile: MismoIncomeProfile = {
    hasAnyIncomeItems,
    hasEmploymentIncome,
    hasNonEmploymentIncome,
    // IRRRL loans can legitimately omit employer fields from MISMO exports.
    employmentFieldsRequired: isVaIrrrl ? false : hasAnyIncomeItems ? hasEmploymentIncome : true,
    // Otherwise keep employer fields required when income is unavailable/ambiguous.
    isVaIrrrl,
  };

  const borrowerFirstName = primaryContact?.firstName ?? getTextFromElement(borrowerParty, 'FirstName');
  const borrowerLastName = primaryContact?.lastName ?? getTextFromElement(borrowerParty, 'LastName');
  const getEmailFromParty = (party: Element | null) =>
    getFirstText(party, [
      'ContactPointEmailValue',
      'EmailAddressText',
      'Email',
      'BorrowerEmailAddress',
    ]);
  const borrowerPhone = primaryContact?.phone ?? (
    getFirstText(borrowerParty, [
      'ContactPointTelephoneValue',
      'TelephoneNumber',
      'PhoneNumber',
      'PhoneNumberValue',
      'BorrowerHomeTelephoneNumber',
    ]) ||
    getFirstText(doc, [
      'ContactPointTelephoneValue',
      'TelephoneNumber',
      'PhoneNumber',
      'PhoneNumberValue',
      'BorrowerHomeTelephoneNumber',
    ]));
  const coBorrowerParty = applicants ? applicants.coBorrowerParty : borrowerParties[1] ?? null;
  const secondaryContact = applicants ? leadershipApplicantContact(coBorrowerParty) : null;
  const hasMultipleBorrowers = borrowerParties.length > 1;
  const coBorrowerFirstName = secondaryContact?.firstName ?? getTextFromElement(coBorrowerParty, 'FirstName');
  const coBorrowerLastName = secondaryContact?.lastName ?? getTextFromElement(coBorrowerParty, 'LastName');
  const coBorrowerPhone = secondaryContact?.phone ?? getFirstText(coBorrowerParty, [
    'ContactPointTelephoneValue',
    'TelephoneNumber',
    'PhoneNumber',
    'PhoneNumberValue',
    'BorrowerHomeTelephoneNumber',
  ]);
  const borrowerEmail = primaryContact?.email ?? (
    getEmailFromParty(borrowerParty) ||
    getFirstText(doc, [
      'ContactPointEmailValue',
      'EmailAddressText',
      'Email',
      'BorrowerEmailAddress',
    ]));
  const coBorrowerEmail = secondaryContact?.email ?? getEmailFromParty(coBorrowerParty);
  const normalizeRepository = (value: string) => value.trim().toUpperCase();
  const toScoreString = (value: string) => {
    const digits = value.trim().match(/\d{2,3}/)?.[0] || '';
    return digits;
  };
  const creditReportNotesByRepo: Record<'EXP' | 'EQF' | 'TUI', string> = {
    EXP: '',
    EQF: '',
    TUI: '',
  };
  const creditScoreContainers = [
    ...Array.from(doc.getElementsByTagNameNS('*', 'CREDIT_SCORE')),
    ...Array.from(doc.getElementsByTagNameNS('*', 'CREDIT_SCORE_DETAIL')),
  ];
  for (const node of creditScoreContainers) {
    const repo = normalizeRepository(
      getFirstText(node, [
        'CreditRepositorySourceType',
        'CreditScoreRepositoryType',
        'BorrowerCreditReportRepositoryType',
        'RepositorySourceType',
        'CreditReportBureauType',
      ])
    );
    const score = toScoreString(
      getFirstText(node, [
        'CreditScoreValue',
        'BorrowerCreditScoreValue',
        'CreditScore',
      ])
    );
    if (!score) continue;
    if (!creditReportNotesByRepo.EXP && (repo.includes('EXP') || repo.includes('EXPERIAN'))) {
      creditReportNotesByRepo.EXP = score;
      continue;
    }
    if (!creditReportNotesByRepo.EQF && (repo.includes('EQF') || repo.includes('EQUIFAX'))) {
      creditReportNotesByRepo.EQF = score;
      continue;
    }
    if (!creditReportNotesByRepo.TUI && (repo.includes('TUI') || repo.includes('TRANSUNION'))) {
      creditReportNotesByRepo.TUI = score;
    }
  }
  const loanLevelCreditScore = toScoreString(
    getFirstText(doc, ['LoanLevelCreditScoreValue'])
  );
  if (loanLevelCreditScore) {
    // Some MISMO exports only provide a single consolidated score.
    if (!creditReportNotesByRepo.EXP) creditReportNotesByRepo.EXP = loanLevelCreditScore;
    if (!creditReportNotesByRepo.EQF) creditReportNotesByRepo.EQF = loanLevelCreditScore;
    if (!creditReportNotesByRepo.TUI) creditReportNotesByRepo.TUI = loanLevelCreditScore;
  }
  const loanOfficer = getTextFromElement(loanOriginatorParty, 'FullName') ||
    [getTextFromElement(loanOriginatorParty, 'FirstName'), getTextFromElement(loanOriginatorParty, 'LastName')].filter(Boolean).join(' ');

  const arriveLoanNumber = selectMismoAriveLoanNumber({
    identifiers: Array.from(doc.getElementsByTagNameNS('*', 'LOAN_IDENTIFIER')).map(id => ({
      type: getTextFromElement(id, 'LoanIdentifierType'),
      otherDescription: getTextFromElement(id, 'LoanIdentifierTypeOtherDescription'),
      value: getTextFromElement(id, 'LoanIdentifier'),
    })),
    losIdentifiers: Array.from(doc.getElementsByTagNameNS('*', 'LoanOriginationSystemLoanIdentifier')).map(node => node.textContent || ''),
    sourceFilename,
  });

  const pilotExport = leadershipTest && !arriveLoanNumber
    ? readLeadershipMismoExport(doc, sourceFilename ?? '', borrowerFirstName, borrowerLastName)
    : null;

  const loanOriginatorType = getText(doc, 'LoanOriginatorType');
  const channel = loanOriginatorType === 'Broker' || loanOriginatorType === 'Correspondent'
    ? loanOriginatorType
    : '';

  const investor = getText(doc, 'ProductProviderName');
  const subjects = doc.getElementsByTagNameNS('*', 'SUBJECT_PROPERTY');
  const subjectProperty =
    subjects[0] ??
    doc.getElementsByTagNameNS('*', 'PROPERTY')[0] ??
    null;
  const propertyStreet = getFirstText(subjectProperty, [
    'AddressLineText',
    'AddressLine1Text',
    'StreetAddress',
    'PropertyStreetAddress',
  ]);
  const propertyUnit = getFirstText(subjectProperty, [
    'AddressUnitIdentifier',
    'UnitIdentifier',
    'UnitNumber',
  ]);
  const propertyCity = getFirstText(subjectProperty, [
    'CityName',
    'AddressCityName',
    'PropertyCityName',
  ]);
  const subjectState = getFirstText(subjectProperty, ['StateCode', 'AddressStateCode', 'PropertyStateCode']);
  const propertyState = (
    subjectState ||
    getFirstText(doc, ['SubjectPropertyStateCode', 'PropertyStateCode'])
  )
    .trim()
    .toUpperCase();
  const propertyZip = normalizeProcessingZip(
    getFirstText(subjectProperty, [
      'PostalCode',
      'AddressPostalCode',
      'PropertyPostalCode',
    ])
  );
  const propertyOccupancy = getFirstText(subjectProperty, [
    'PropertyUsageType',
    'OccupancyType',
    'IntendedOccupancyType',
  ]);

  const mortgageType = getText(doc, 'MortgageType');
  const mortgageTypeNormalized = mortgageType.trim().toUpperCase();
  const loanType =
    ['Conventional', 'FHA', 'VA'].includes(mortgageType) ? mortgageType : '';

  const loanPurposeType = getText(doc, 'LoanPurposeType').trim().toUpperCase();
  const loanProgram =
    loanPurposeType === 'PURCHASE'
      ? 'Purchase'
      : '';
  const loanAmount =
    getText(doc, 'BaseLoanAmount') || getText(doc, 'NoteAmount');
  const homeValue =
    getText(doc, 'PropertyEstimatedValueAmount') ||
    getText(doc, 'EstimatedValueAmount');

  const employerName =
    getFirstText(primaryEmployment, ['EmployerName', 'LegalEntityName']) ||
    getFirstText(primaryEmployer, [
      'EmployerName',
      'LegalEntityName',
      'FullName',
      'Name',
    ]) ||
    getFirstText(employerParty, ['FullName', 'Name']);
  const employerAddressParts = [
    getFirstText(primaryEmployer, ['AddressLineText']),
    getFirstText(primaryEmployer, ['CityName']),
    getFirstText(primaryEmployer, ['StateCode']),
    getFirstText(primaryEmployer, ['PostalCode']),
    getFirstText(primaryEmployment, ['AddressLineText']),
    getFirstText(primaryEmployment, ['CityName']),
    getFirstText(primaryEmployment, ['StateCode']),
    getFirstText(primaryEmployment, ['PostalCode']),
  ].filter(Boolean);
  const employerAddress =
    employerAddressParts.join(', ') ||
    getFirstText(employerParty, ['AddressLineText']) ||
    getFirstText(doc, ['EmployerAddress']);
  const employerDurationLineOfWork = getFirstText(doc, [
    'EmploymentTimeInLineOfWorkMonthsCount',
    'EmploymentMonthsOnJobCount',
    'EmploymentMonthsInCurrentJobCount',
    'BorrowerTotalYearsInLineOfWorkCount',
  ]);
  const yearBuiltProperty = getFirstText(doc, [
    'PropertyStructureBuiltYear',
    'BuiltYear',
    'YearBuilt',
  ]);
  const yearAquired = getFirstText(doc, [
    'PropertyAcquiredYear',
    'AcquiredYear',
    'PropertyPurchaseYear',
  ]);
  const mannerInWhichTitleWillBeHeld = getFirstText(doc, [
    'EstateHeldInNameType',
    'MannerOfTitleHeldType',
    'TitleHeldDescription',
    'PropertyEstateType',
    'BorrowerRelationshipTitleType',
  ]);

  return {
    loanOfficer,
    ...(retainSubject && { subjectProperty: importedSubjectProperty({
      loanNumber: arriveLoanNumber,
      subjectCount: subjects.length,
      addressCount: subjectProperty?.getElementsByTagNameNS('*', 'ADDRESS').length ?? 0,
      street: propertyStreet,
      unit: propertyUnit,
      city: propertyCity,
      state: subjectState,
      zip: propertyZip,
    }) }),
    ...(leadershipTest && { leadershipOfficerEmail: leadershipOriginatorEmail(findPartiesByRole('LoanOriginator')) }),
    borrowerFirstName,
    borrowerLastName,
    borrowerPhone,
    borrowerEmail,
    coBorrowerFirstName,
    coBorrowerLastName,
    coBorrowerPhone,
    coBorrowerEmail,
    hasMultipleBorrowers,
    arriveLoanNumber: pilotExport?.loanNumber ?? arriveLoanNumber,
    ...(pilotExport && { leadershipExportGuid: pilotExport.guid }),
    channel,
    investor,
    loanType,
    loanProgram,
    loanAmount,
    propertyStreet,
    propertyUnit,
    propertyCity,
    propertyState,
    propertyZip,
    propertyOccupancy,
    homeValue,
    employerName,
    employerAddress,
    employerDurationLineOfWork,
    yearBuiltProperty,
    yearAquired,
    mannerInWhichTitleWillBeHeld,
    creditReportNotesExp: creditReportNotesByRepo.EXP,
    creditReportNotesEqf: creditReportNotesByRepo.EQF,
    creditReportNotesTui: creditReportNotesByRepo.TUI,
    incomeProfile,
  };
}

function SubmissionProgress({
  type,
  currentStep,
  totalSteps,
  onStepRequest,
}: {
  type: SubmissionType;
  currentStep: number;
  totalSteps: number;
  onStepRequest: (step: SubmissionStep) => void;
}) {
  const clampedStep = Math.min(Math.max(currentStep, 1), totalSteps);
  const progressPercent = (clampedStep / totalSteps) * 100;
  const isQcTone = type === 'QC';
  const isPlusOneTone = type === 'PLUS_ONE';
  const stepLabels =
    isPlusOneTone
      ? ['Upload MISMO', '+1 Details']
      : isQcTone
      ? ['Upload MISMO', 'Processing Method', 'Processing Details', ...(totalSteps === 4 ? ['Documents'] : [])]
      : ['Upload MISMO', 'Disclosure Details'];

  const containerClass = isPlusOneTone
    ? 'border-emerald-200 bg-emerald-50/40'
    : isQcTone
    ? 'border-violet-200 bg-violet-50/40'
    : 'border-blue-200 bg-blue-50/40';
  const stepMetaClass = isPlusOneTone ? 'text-emerald-700' : isQcTone ? 'text-violet-700' : 'text-blue-700';
  const trackClass = isPlusOneTone ? 'bg-emerald-100' : isQcTone ? 'bg-violet-100' : 'bg-blue-100';
  const fillClass = isPlusOneTone ? 'bg-emerald-500' : isQcTone ? 'bg-violet-500' : 'bg-blue-500';
  const completedStepClass = isPlusOneTone
    ? 'border-emerald-300 bg-emerald-100 text-emerald-800'
    : isQcTone
    ? 'border-violet-300 bg-violet-100 text-violet-800'
    : 'border-blue-300 bg-blue-100 text-blue-800';
  const activeStepClass = isPlusOneTone
    ? 'border-emerald-300 bg-white text-emerald-700'
    : isQcTone
    ? 'border-violet-300 bg-white text-violet-700'
    : 'border-blue-300 bg-white text-blue-700';
  const title =
    type === 'PLUS_ONE'
      ? 'Submit +1'
      : type === 'QC'
      ? 'Submit for Processing'
      : 'Submit for Disclosures';

  return (
    <div className={`rounded-xl border p-4 ${containerClass}`}>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-semibold text-slate-900">
          {title}
        </p>
        <p className={`text-xs font-semibold uppercase tracking-wide ${stepMetaClass}`}>
          Step {clampedStep} of {totalSteps}
        </p>
      </div>
      <div className={`h-2 w-full overflow-hidden rounded-full ${trackClass}`}>
        <div
          className={`h-full rounded-full transition-all duration-300 ease-out ${fillClass}`}
          style={{ width: `${progressPercent}%` }}
        />
      </div>
      <div className={`mt-3 grid gap-2 ${totalSteps === 4 ? 'grid-cols-2 sm:grid-cols-4' : totalSteps === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {stepLabels.map((label, idx) => {
          const stepNumber = idx + 1;
          const isComplete = stepNumber < clampedStep;
          const isActive = stepNumber === clampedStep;
          return (
            <button
              key={label}
              type="button"
              onClick={() => onStepRequest(stepNumber as SubmissionStep)}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                isComplete
                  ? completedStepClass
                  : isActive
                  ? activeStepClass
                  : 'border-slate-200 bg-white text-slate-500'
              }`}
            >
              {stepNumber}. {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Tie the optional address to the last upload and check the editable loan
// number again on submit. A skipped, failed or superseded import has no address.
function usePreProcessingMismo() {
  const [isParsingMismo, setIsParsingMismo] = useState(false);
  const sequence = useRef(0);
  const property = useRef<ImportedSubjectProperty | null>(null);
  const skipMismo = () => {
    sequence.current++;
    property.current = null;
    setIsParsingMismo(false);
  };
  const readMismo = async (file: File) => {
    const upload = ++sequence.current;
    property.current = null;
    setIsParsingMismo(true);
    try {
      const text = await file.text();
      if (upload !== sequence.current) return null;
      const prefill = parseMismoXml(text, file.name, false, true);
      property.current = prefill.subjectProperty ?? null;
      return prefill;
    } catch (error) {
      if (upload !== sequence.current) return null;
      throw error;
    } finally {
      if (upload === sequence.current) setIsParsingMismo(false);
    }
  };
  const addressFields = (loanNumber: string) => subjectPropertyFields(property.current, loanNumber);
  return { readMismo, skipMismo, isParsingMismo, addressFields };
}

function PlusOneForm({
  isLoanOfficerAssistant,
  loanOfficerOptions,
  onSubmitted,
  onStepChange,
  currentStep,
  onSubmissionOverlay,
}: {
  isLoanOfficerAssistant: boolean;
  loanOfficerOptions: Array<{ id: string; name: string }>;
  onSubmitted: () => void;
  onStepChange: (step: SubmissionStep) => void;
  currentStep: SubmissionStep;
  onSubmissionOverlay: (phase: null | 'submitting' | 'success') => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { readMismo, skipMismo, isParsingMismo, addressFields } = usePreProcessingMismo();
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [importError, setImportError] = useState('');
  const [submitMessage, setSubmitMessage] = useState('');
  const [submitErrorCode, setSubmitErrorCode] = useState<string | null>(null);
  const [form, setForm] = useState({
    loanOfficer: '',
    loanOfficerId: '',
    secondaryLoanOfficerId: '',
    borrowerFirstName: '',
    borrowerLastName: '',
    borrowerPhone: '',
    borrowerEmail: '',
    arriveLoanNumber: '',
    lender: '',
    loanType: '',
    loanProgram: '',
    loanAmount: '',
    projectedRevenue: '',
    leadSource: '',
    leadVendor: '',
    nextMilestone: '',
    notes: '',
  });

  const loanAmountField = useLoanAmountField(form.loanAmount);
  const update = (key: keyof typeof form, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const lenderNames = PAYROLL_LENDER_OPTIONS;
  const requiredFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    { key: 'loanOfficerId', label: 'Primary Loan Officer' },
    { key: 'secondaryLoanOfficerId', label: 'Secondary Loan Officer' },
    { key: 'borrowerFirstName', label: 'Borrower First Name' },
    { key: 'borrowerLastName', label: 'Borrower Last Name' },
    { key: 'arriveLoanNumber', label: 'Arrive Loan Number' },
    { key: 'lender', label: 'Lender / Investor' },
    { key: 'loanType', label: 'Loan Type' },
    { key: 'loanAmount', label: 'Loan Amount' },
    { key: 'projectedRevenue', label: 'Projected Revenue' },
    { key: 'leadSource', label: 'Lead Source' },
    ...(form.leadSource === 'Lead Buy'
      ? ([{ key: 'leadVendor', label: 'Lead Vendor' }] as const)
      : []),
    { key: 'nextMilestone', label: 'Next Milestone' },
  ];
  const missingKeys = new Set<keyof typeof form>(
    requiredFields
      .filter(({ key }) => !String(form[key] ?? '').trim())
      .map(({ key }) => key)
  );
  const highlightedMissingFields = showValidationErrors ? missingKeys : new Set<keyof typeof form>();

  const handleFileUpload = async (file: File | null) => {
    if (!file) return;
    try {
      const prefill = await readMismo(file);
      if (!prefill) return;
      setImportError('');
      setSubmitMessage('');
      setSubmitErrorCode(null);
      setForm((prev) => ({
        ...prev,
        borrowerFirstName: prefill.borrowerFirstName || prev.borrowerFirstName,
        borrowerLastName: prefill.borrowerLastName || prev.borrowerLastName,
        borrowerPhone: prefill.borrowerPhone || prev.borrowerPhone,
        borrowerEmail: prefill.borrowerEmail || prev.borrowerEmail,
        arriveLoanNumber: prefill.arriveLoanNumber || '',
        loanType: prefill.loanType || prev.loanType,
        loanProgram: prefill.loanProgram || prev.loanProgram,
        loanAmount: prefill.loanAmount || prev.loanAmount,
      }));
      onStepChange(2);
    } catch {
      setImportError('Could not read this MISMO file. Please verify the XML export.');
      onStepChange(1);
    }
  };

  const handleSkipMismo = () => {
    skipMismo();
    setImportError('');
    setSubmitMessage('');
    setSubmitErrorCode(null);
    setShowValidationErrors(false);
    onStepChange(2);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmitting) return;
    setShowValidationErrors(true);
    setSubmitMessage('');
    setSubmitErrorCode(null);
    if (!loanAmountField.validate()) return;
    const missingLabels = requiredFields
      .filter(({ key }) => !String(form[key] ?? '').trim())
      .map(({ label }) => label);
    if (missingLabels.length > 0) {
      setSubmitMessage(`Please complete required fields: ${missingLabels.join(', ')}.`);
      return;
    }
    setIsSubmitting(true);
    onSubmissionOverlay('submitting');
    const result = await createPlusOneSubmission({
      loanOfficerName: form.loanOfficer,
      loanOfficerId: form.loanOfficerId || undefined,
      secondaryLoanOfficerId:
        form.secondaryLoanOfficerId === SECONDARY_LO_NA_VALUE
          ? null
          : form.secondaryLoanOfficerId || undefined,
      borrowerFirstName: form.borrowerFirstName,
      borrowerLastName: form.borrowerLastName,
      borrowerPhone: form.borrowerPhone,
      borrowerEmail: form.borrowerEmail,
      arriveLoanNumber: form.arriveLoanNumber,
      loanAmount: form.loanAmount,
      notes: form.notes,
      submissionData: { ...form, ...addressFields(form.arriveLoanNumber) },
    });
    if (!result.success) {
      setSubmitMessage(result.error || 'Failed to submit +1.');
      setSubmitErrorCode('code' in result && typeof result.code === 'string' ? result.code : null);
      setIsSubmitting(false);
      onSubmissionOverlay(null);
      return;
    }
    onSubmitted();
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {currentStep === 1 ? (
        <DisclosureMismoStep
          onFileSelected={handleFileUpload}
          isParsing={isParsingMismo}
          importError={importError}
          tone="green"
          onSkipMismo={handleSkipMismo}
        />
      ) : (
        <>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
            <p className="text-sm font-bold text-emerald-900">Submit +1 Details</p>
            <p className="mt-1 text-xs font-medium text-emerald-800">
              Use this to capture originated clients and files approaching disclosures or processing for upper-management visibility.
              {isLoanOfficerAssistant ? ' Choose the loan officer this +1 should count toward.' : ''}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="space-y-1 text-sm">
              <span
                className={
                  highlightedMissingFields.has('loanOfficerId')
                    ? 'font-medium text-red-700'
                    : 'text-slate-700 font-medium'
                }
              >
                Primary Loan Officer *
              </span>
              <select
                className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
                  highlightedMissingFields.has('loanOfficerId')
                    ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                    : 'border border-slate-200 bg-white focus:border-emerald-500 focus:ring-emerald-500/20'
                }`}
                value={form.loanOfficerId}
                onChange={(event) => {
                  const selectedId = event.target.value;
                  const selectedLoanOfficer =
                    loanOfficerOptions.find((option) => option.id === selectedId) || null;
                  setForm((prev) => ({
                    ...prev,
                    loanOfficerId: selectedId,
                    loanOfficer: selectedLoanOfficer?.name || '',
                  }));
                }}
                required
              >
                <option value="">Select primary loan officer...</option>
                {loanOfficerOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-sm">
              <span
                className={
                  highlightedMissingFields.has('secondaryLoanOfficerId')
                    ? 'font-medium text-red-700'
                    : 'text-slate-700 font-medium'
                }
              >
                Secondary Loan Officer *
              </span>
              <select
                className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
                  highlightedMissingFields.has('secondaryLoanOfficerId')
                    ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                    : 'border border-slate-200 bg-white focus:border-emerald-500 focus:ring-emerald-500/20'
                }`}
                value={form.secondaryLoanOfficerId}
                onChange={(event) => update('secondaryLoanOfficerId', event.target.value)}
                required
              >
                <option value="">Select secondary loan officer...</option>
                <option value={SECONDARY_LO_NA_VALUE}>N/A</option>
                {loanOfficerOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>

            <Input label="Borrower First Name" value={form.borrowerFirstName} onChange={(v) => update('borrowerFirstName', v)} required invalid={highlightedMissingFields.has('borrowerFirstName')} />
            <Input label="Borrower Last Name" value={form.borrowerLastName} onChange={(v) => update('borrowerLastName', v)} required invalid={highlightedMissingFields.has('borrowerLastName')} />
            <Input label="Borrower Phone" value={form.borrowerPhone} onChange={(v) => update('borrowerPhone', v)} />
            <Input label="Borrower Email" value={form.borrowerEmail} onChange={(v) => update('borrowerEmail', v)} />
            <Input label="Arrive Loan Number" value={form.arriveLoanNumber} onChange={(v) => update('arriveLoanNumber', v)} required invalid={highlightedMissingFields.has('arriveLoanNumber')} />
            <Select label="Lender / Investor" value={form.lender} onChange={(v) => update('lender', v)} options={lenderNames} required invalid={highlightedMissingFields.has('lender')} />
            <Select label="Loan Type" value={form.loanType} onChange={(v) => update('loanType', v)} options={loanTypeOptions} required invalid={highlightedMissingFields.has('loanType')} />
            <Select label="Loan Program" value={form.loanProgram} onChange={(v) => update('loanProgram', v)} options={['Cash out', 'Rate and Term', 'IRRRL', 'Streamline', 'Purchase']} />
            <Input {...loanAmountField.props} label="Loan Amount" value={form.loanAmount} onChange={(v) => update('loanAmount', v)} required invalid={highlightedMissingFields.has('loanAmount')} />
            <Input label="Projected Revenue" value={form.projectedRevenue} onChange={(v) => update('projectedRevenue', v)} required invalid={highlightedMissingFields.has('projectedRevenue')} />
            <Select
              label="Lead Source"
              value={form.leadSource}
              onChange={(value) =>
                setForm((prev) => ({
                  ...prev,
                  leadSource: value,
                  leadVendor: value === 'Lead Buy' ? prev.leadVendor : '',
                }))
              }
              options={leadSourceOptions}
              required
              invalid={highlightedMissingFields.has('leadSource')}
            />
            {form.leadSource === 'Lead Buy' && (
              <Select
                label="Lead Vendor"
                value={form.leadVendor}
                onChange={(value) => update('leadVendor', value)}
                options={leadVendorOptions}
                required
                invalid={highlightedMissingFields.has('leadVendor')}
              />
            )}
            <Select
              label="Next Milestone"
              value={form.nextMilestone}
              onChange={(v) => update('nextMilestone', v)}
              options={['Getting ready for disclosures', 'Submitting to disclosures', 'Getting ready for processing', 'Submitting to processing']}
              required
              invalid={highlightedMissingFields.has('nextMilestone')}
            />
          </div>

          <Textarea
            label="Notes"
            value={form.notes}
            onChange={(v) => update('notes', v)}
          />

          {submitMessage && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {submitErrorCode && (
                <p className="mb-1 inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-red-700 ring-1 ring-red-200">
                  {submitErrorCode}
                </p>
              )}
              <p className="font-semibold">{submitMessage}</p>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-70"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {isSubmitting ? 'Submitting +1...' : 'Submit +1'}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function DisclosuresForm({
  isLoanOfficerAssistant,
  loanOfficerOptions,
  sourceLoanId,
  initialPrefill,
  onSubmitted,
  onStepChange,
  currentStep,
  onSubmissionOverlay,
}: {
  isLoanOfficerAssistant: boolean;
  loanOfficerOptions: Array<{ id: string; name: string }>;
  sourceLoanId?: string;
  initialPrefill?: Record<string, unknown>;
  onSubmitted: () => void;
  onStepChange: (step: SubmissionStep) => void;
  currentStep: SubmissionStep;
  onSubmissionOverlay: (phase: null | 'submitting' | 'success') => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showValidationErrors, setShowValidationErrors] = useState(true);
  const { readMismo, isParsingMismo, addressFields } = usePreProcessingMismo();
  const [form, setForm] = useState(() =>
    initializePrefilledForm(
      {
        qualificationStatus: '',
        loanOfficer: '',
        loanOfficerId: '',
        secondaryLoanOfficerId: '',
        borrowerFirstName: '',
        borrowerLastName: '',
        borrowerPhone: '',
        borrowerEmail: '',
        coBorrowerEmail: '',
        hasMultipleBorrowers: false as boolean,
        arriveLoanNumber: '',
        channel: '',
        investor: '',
        leadSource: '',
        leadVendor: '',
        processingMethod: '',
        processingAssignmentGroup: '',
        processingAssignmentLabel: '',
        loanType: '',
        loanProgram: '',
        loanAmount: '',
        projectedRevenue: '',
        homeValue: '',
        employerName: '',
        employerAddress: '',
        employerDurationLineOfWork: '',
        yearBuiltProperty: '',
        yearAquired: '',
        mannerInWhichTitleWillBeHeld: '',
        runId: '',
        pricingOption: '',
        aus: '',
        creditReportType: '',
        notes: '',
      },
      initialPrefill,
    ),
  );
  const [importError, setImportError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [mismoIncomeProfile, setMismoIncomeProfile] = useState<MismoIncomeProfile>(
    initialPrefill?.incomeProfile &&
      typeof initialPrefill.incomeProfile === 'object'
      ? (initialPrefill.incomeProfile as MismoIncomeProfile)
      : DEFAULT_MISMO_INCOME_PROFILE
  );
  const mimoRequiredFieldsRef = useRef<HTMLDivElement | null>(null);
  const [buttonFiles, setButtonFiles] = useState<{
    avm: File | null;
    titleSheet: File | null;
    pricingSheet: File | null;
  }>({
    avm: null,
    titleSheet: null,
    pricingSheet: null,
  });
  const disclosureStep = currentStep;

  const loanAmountField = useLoanAmountField(form.loanAmount);
  const update = (key: keyof typeof form, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const investorSelectionInvalid = !investorOptionSet.has(form.investor.trim().toUpperCase());
  const shouldHighlightInvestorImmediately =
    investorSelectionInvalid && Boolean(form.arriveLoanNumber.trim() || form.borrowerFirstName.trim());
  const isButtonInvestor = form.investor === 'Button';
  const hasButtonBorrowerEmailMatch =
    isButtonInvestor &&
    form.hasMultipleBorrowers &&
    Boolean(form.borrowerEmail.trim()) &&
    Boolean(form.coBorrowerEmail.trim()) &&
    form.borrowerEmail.trim().toLowerCase() ===
      form.coBorrowerEmail.trim().toLowerCase();
  const buttonBorrowerEmailMatchError =
    "You cant have the Borrower and Co borrower's emails match for Button. Please reupload when done.";
  const hasAllButtonAttachments =
    !!buttonFiles.avm && !!buttonFiles.titleSheet && !!buttonFiles.pricingSheet;
  const employerReadonlyFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    { key: 'employerName', label: 'Employer Name' },
    { key: 'employerAddress', label: 'Employer Address' },
    { key: 'employerDurationLineOfWork', label: 'Employer - Duration in Line of Work' },
  ];
  const alwaysRequiredReadonlyFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    { key: 'yearBuiltProperty', label: 'Year Built (Property)' },
    { key: 'mannerInWhichTitleWillBeHeld', label: 'Manner in Which Title Will be Held' },
  ];
  const isPurchaseLikeLoan = form.loanProgram.trim().toUpperCase() === 'PURCHASE';
  const yearAquiredReadonlyField: ReadonlyArray<{ key: keyof typeof form; label: string }> =
    isPurchaseLikeLoan ? [] : [{ key: 'yearAquired', label: 'Year Aquired' }];
  const requiredReadonlyFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    ...(mismoIncomeProfile.employmentFieldsRequired ? employerReadonlyFields : []),
    ...alwaysRequiredReadonlyFields,
    ...yearAquiredReadonlyField,
  ];
  const missingReadonlyKeys = new Set(
    requiredReadonlyFields
      .filter(({ key }) => !String(form[key] ?? '').trim())
      .map(({ key }) => key)
  );
  const missingReadonlyLabels = requiredReadonlyFields
    .filter(({ key }) => !String(form[key] ?? '').trim())
    .map(({ label }) => label);
  const missingMismoLabels = [
    !form.borrowerPhone.trim() ? 'Borrower Phone' : null,
    !form.borrowerEmail.trim() ? 'Borrower Email' : null,
    ...missingReadonlyLabels,
  ].filter(Boolean) as string[];
  const requiredEntryFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    { key: 'loanOfficerId', label: 'Primary Loan Officer' },
    { key: 'secondaryLoanOfficerId', label: 'Secondary Loan Officer' },
    { key: 'arriveLoanNumber', label: 'Arrive Loan Number' },
    { key: 'borrowerFirstName', label: 'Borrower First Name' },
    { key: 'borrowerLastName', label: 'Borrower Last Name' },
    { key: 'loanType', label: 'Loan Type' },
    { key: 'loanProgram', label: 'Loan Program' },
    { key: 'loanAmount', label: 'Loan Amount' },
    { key: 'projectedRevenue', label: 'Projected Revenue' },
    { key: 'homeValue', label: 'Home Value' },
    { key: 'aus', label: 'AUS' },
    { key: 'creditReportType', label: 'Credit Report Type' },
    { key: 'channel', label: 'Channel' },
    { key: 'investor', label: 'Investor' },
    { key: 'leadSource', label: 'Lead Source' },
    ...(form.leadSource === 'Lead Buy'
      ? ([{ key: 'leadVendor', label: 'Lead Vendor' }] as const)
      : []),
  ];
  const missingEntryKeys = new Set<keyof typeof form>(
    requiredEntryFields
      .filter(({ key }) => {
        if (key === 'investor') return investorSelectionInvalid;
        return !String(form[key] ?? '').trim();
      })
      .map(({ key }) => key)
  );
  const highlightedMissingFields = new Set<keyof typeof form>();
  if (showValidationErrors) {
    for (const key of missingEntryKeys) highlightedMissingFields.add(key);
    if (form.qualificationStatus !== 'Yes') highlightedMissingFields.add('qualificationStatus');
    if (!form.borrowerPhone.trim()) highlightedMissingFields.add('borrowerPhone');
    if (!form.borrowerEmail.trim()) highlightedMissingFields.add('borrowerEmail');
    if (isButtonInvestor) {
      if (!form.runId.trim()) highlightedMissingFields.add('runId');
      if (!form.pricingOption.trim()) highlightedMissingFields.add('pricingOption');
    }
  }
  const missingButtonAvm = showValidationErrors && isButtonInvestor && !buttonFiles.avm;
  const missingButtonTitleSheet =
    showValidationErrors && isButtonInvestor && !buttonFiles.titleSheet;
  const missingButtonPricingSheet =
    showValidationErrors && isButtonInvestor && !buttonFiles.pricingSheet;

  const uploadDisclosureAttachment = async (
    taskId: string,
    file: File,
    labeledFilename: string
  ) => {
    const upload = await createTaskAttachmentUploadUrl({
      taskId,
      purpose: TaskAttachmentPurpose.OTHER,
      filename: labeledFilename,
    });

    if (!upload.success || !upload.signedUrl || !upload.path) {
      throw new Error(upload.error || 'Failed to initialize file upload.');
    }

    const put = await fetch(upload.signedUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });

    if (!put.ok) {
      throw new Error('Failed to upload file.');
    }

    const saved = await finalizeTaskAttachment({
      taskId,
      purpose: TaskAttachmentPurpose.OTHER,
      storagePath: upload.path,
      filename: labeledFilename,
      contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    });

    if (!saved.success) {
      throw new Error(saved.error || 'Failed to save uploaded file.');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError('');
    setShowValidationErrors(true);

    if (!loanAmountField.validate()) return;
    const missingEntryLabels = requiredEntryFields
      .filter(({ key }) => {
        if (key === 'investor') return investorSelectionInvalid;
        return !String(form[key] ?? '').trim();
      })
      .map(({ label }) => label);
    if (missingEntryLabels.length > 0) {
      setSubmitError(
        `Please complete required fields before submitting: ${missingEntryLabels.join(', ')}.`
      );
      window.alert(
        `Please complete required fields before submitting: ${missingEntryLabels.join(', ')}.`
      );
      return;
    }

    if (form.qualificationStatus !== 'Yes') {
      setSubmitError('Qualification Status must be set to Yes before submitting.');
      return;
    }

    if (!form.borrowerPhone.trim() || !form.borrowerEmail.trim()) {
      const phoneEmailError =
        'Borrower Phone and Borrower Email are required from MISMO before submitting.';
      setSubmitError(phoneEmailError);
      mimoRequiredFieldsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.alert(
        `${phoneEmailError} Please complete the missing items in Arrive, export a new MISMO 3.4 file, and re-upload it.`
      );
      return;
    }

    if (missingReadonlyLabels.length > 0) {
      const missingReadonlyError = `MISMO is missing required fields: ${missingReadonlyLabels.join(
        ', '
      )}.`;
      setSubmitError(
        `${missingReadonlyError} Please complete them in Arrive before exporting MISMO 3.4.`
      );
      mimoRequiredFieldsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.alert(
        `${missingReadonlyError} Please complete these items in Arrive, export a fresh MISMO 3.4 file, and re-upload it.`
      );
      return;
    }

    if (hasButtonBorrowerEmailMatch) {
      setSubmitError(buttonBorrowerEmailMatchError);
      mimoRequiredFieldsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.alert(buttonBorrowerEmailMatchError);
      return;
    }

    if (isButtonInvestor) {
      if (!form.runId.trim() || !form.pricingOption.trim()) {
        setSubmitError('Run ID and Pricing Option are required for Button.');
        return;
      }
      if (!hasAllButtonAttachments) {
        setSubmitError(
          'Attach AVM, Title Sheet, and Pricing Sheet for Button submissions.'
        );
        return;
      }
    }

    setIsSubmitting(true);
    onSubmissionOverlay('submitting');
    let res: Awaited<ReturnType<typeof createSubmissionTask>>;
    try {
      res = await createSubmissionTask({
        submissionType: 'DISCLOSURES',
        sourceLoanId,
        loanOfficerName: form.loanOfficer,
        loanOfficerId: form.loanOfficerId || undefined,
        secondaryLoanOfficerId:
          form.secondaryLoanOfficerId === SECONDARY_LO_NA_VALUE
            ? null
            : form.secondaryLoanOfficerId || undefined,
        borrowerFirstName: form.borrowerFirstName,
        borrowerLastName: form.borrowerLastName,
        borrowerPhone: form.borrowerPhone,
        borrowerEmail: form.borrowerEmail,
        arriveLoanNumber: form.arriveLoanNumber,
        loanAmount: form.loanAmount,
        notes: form.notes,
        submissionData: { ...form, ...addressFields(form.arriveLoanNumber), incomeProfile: mismoIncomeProfile },
        buttonRequiredAttachments: isButtonInvestor
          ? {
              avm: Boolean(buttonFiles.avm),
              titleSheet: Boolean(buttonFiles.titleSheet),
              pricingSheet: Boolean(buttonFiles.pricingSheet),
            }
          : undefined,
      });
    } catch {
      setSubmitError('Could not submit this disclosure request.');
      setIsSubmitting(false);
      onSubmissionOverlay(null);
      return;
    }

    if (!res.success) {
      const failureMessage = res.error || 'Could not submit this disclosure request.';
      setSubmitError(failureMessage);
      if (isMismoValidationErrorMessage(failureMessage)) {
        mimoRequiredFieldsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.alert(failureMessage);
      }
      setIsSubmitting(false);
      onSubmissionOverlay(null);
      return;
    }

    if (isButtonInvestor && res.taskId) {
      try {
        if (buttonFiles.avm) {
          await uploadDisclosureAttachment(
            res.taskId,
            buttonFiles.avm,
            `Attach AVM - ${buttonFiles.avm.name}`
          );
        }
        if (buttonFiles.titleSheet) {
          await uploadDisclosureAttachment(
            res.taskId,
            buttonFiles.titleSheet,
            `Attach Title Sheet - ${buttonFiles.titleSheet.name}`
          );
        }
        if (buttonFiles.pricingSheet) {
          await uploadDisclosureAttachment(
            res.taskId,
            buttonFiles.pricingSheet,
            `Attach Pricing Sheet - ${buttonFiles.pricingSheet.name}`
          );
        }
      } catch (attachError) {
        console.error('Button attachment upload failed after task was created:', attachError);
      }
    }

    onSubmitted();
  };

  const handleFileUpload = async (file: File | null) => {
    if (!file) return;
    try {
      const prefill = await readMismo(file);
      if (!prefill) return;
      const parsedIncomeProfile = prefill.incomeProfile || DEFAULT_MISMO_INCOME_PROFILE;
      const mergedLoanProgram = String(
        prefill.loanProgram || form.loanProgram || ''
      ).trim().toUpperCase();
      const isPurchaseLikeLoanFromImport = mergedLoanProgram === 'PURCHASE';
      const yearAquiredReadonlyImportField: ReadonlyArray<{
        key: keyof typeof form;
        label: string;
      }> = [{ key: 'yearAquired', label: 'Year Aquired' }];
      const readonlyFieldsForThisImport: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
        ...(parsedIncomeProfile.employmentFieldsRequired ? employerReadonlyFields : []),
        ...alwaysRequiredReadonlyFields,
        ...(isPurchaseLikeLoanFromImport ? [] : yearAquiredReadonlyImportField),
      ];
      setImportError('');
      setSubmitError('');
      setMismoIncomeProfile(parsedIncomeProfile);
      setForm((prev) => ({
        ...prev,
        borrowerFirstName: prefill.borrowerFirstName || prev.borrowerFirstName,
        borrowerLastName: prefill.borrowerLastName || prev.borrowerLastName,
        borrowerPhone: prefill.borrowerPhone || prev.borrowerPhone,
        borrowerEmail: prefill.borrowerEmail || prev.borrowerEmail,
        coBorrowerEmail: prefill.coBorrowerEmail || prev.coBorrowerEmail,
        hasMultipleBorrowers: Boolean(prefill.hasMultipleBorrowers),
        arriveLoanNumber: sourceLoanId ? prev.arriveLoanNumber : prefill.arriveLoanNumber || '',
        channel: prefill.channel || prev.channel,
        investor: prefill.investor || prev.investor,
        loanType: prefill.loanType || prev.loanType,
        loanProgram: prefill.loanProgram || prev.loanProgram,
        loanAmount: prefill.loanAmount || prev.loanAmount,
        homeValue: prefill.homeValue || prev.homeValue,
        employerName: prefill.employerName || prev.employerName,
        employerAddress: prefill.employerAddress || prev.employerAddress,
        employerDurationLineOfWork:
          prefill.employerDurationLineOfWork || prev.employerDurationLineOfWork,
        yearBuiltProperty: prefill.yearBuiltProperty || prev.yearBuiltProperty,
        yearAquired: prefill.yearAquired || prev.yearAquired,
        mannerInWhichTitleWillBeHeld:
          prefill.mannerInWhichTitleWillBeHeld || prev.mannerInWhichTitleWillBeHeld,
      }));
      const merged = {
        ...form,
        borrowerPhone: prefill.borrowerPhone || form.borrowerPhone,
        borrowerEmail: prefill.borrowerEmail || form.borrowerEmail,
        coBorrowerEmail: prefill.coBorrowerEmail || form.coBorrowerEmail,
        hasMultipleBorrowers: Boolean(prefill.hasMultipleBorrowers),
        employerName: prefill.employerName || form.employerName,
        employerAddress: prefill.employerAddress || form.employerAddress,
        employerDurationLineOfWork:
          prefill.employerDurationLineOfWork || form.employerDurationLineOfWork,
        yearBuiltProperty: prefill.yearBuiltProperty || form.yearBuiltProperty,
        yearAquired: prefill.yearAquired || form.yearAquired,
        mannerInWhichTitleWillBeHeld:
          prefill.mannerInWhichTitleWillBeHeld || form.mannerInWhichTitleWillBeHeld,
      };
      const missingFromMismo = [
        !String(merged.borrowerPhone ?? '').trim() ? 'Borrower Phone' : null,
        !String(merged.borrowerEmail ?? '').trim() ? 'Borrower Email' : null,
        ...readonlyFieldsForThisImport
          .filter(({ key }) => !String(merged[key] ?? '').trim())
          .map(({ label }) => label),
      ].filter(Boolean) as string[];
      if (missingFromMismo.length > 0) {
        const warningMessage = `MISMO is missing required fields: ${missingFromMismo.join(
          ', '
        )}. Please complete these in Arrive, export a new MISMO 3.4 file, and re-upload.`;
        setSubmitError(warningMessage);
        window.alert(warningMessage);
      }
      onStepChange(2);
    } catch {
      setImportError('Could not read this MISMO file. Please verify the XML export.');
      setMismoIncomeProfile(DEFAULT_MISMO_INCOME_PROFILE);
      onStepChange(1);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {disclosureStep === 1 ? (
        <DisclosureMismoStep
          onFileSelected={handleFileUpload}
          isParsing={isParsingMismo}
          importError={importError}
        />
      ) : (
        <>
          <div
            className={`rounded-xl border p-4 ${
              form.qualificationStatus === 'No'
                ? 'border-rose-200 bg-rose-50/80'
                : 'border-slate-200 bg-slate-50/70'
            }`}
          >
            <RadioGroup
              label="Is this Loan in Qualification Status?"
              value={form.qualificationStatus}
              onChange={(v) => update('qualificationStatus', v)}
              options={['Yes', 'No']}
              required
              invalid={highlightedMissingFields.has('qualificationStatus')}
            />
            <p className="mt-1 text-xs font-medium text-slate-500">
              Required: this must be Yes to continue.
            </p>
          </div>
          {importError && (
            <p className="text-xs text-red-600">{importError}</p>
          )}
          {submitError && !isMismoValidationErrorMessage(submitError) && (
            <p className="text-xs text-red-600">{submitError}</p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="space-y-1 text-sm">
          <span
            className={
              highlightedMissingFields.has('loanOfficerId')
                ? 'font-medium text-red-700'
                : 'text-slate-700 font-medium'
            }
          >
            Primary Loan Officer *
          </span>
          <select
            className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
              highlightedMissingFields.has('loanOfficerId')
                ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
            }`}
            value={form.loanOfficerId}
            onChange={(event) => {
              const selectedId = event.target.value;
              const selectedLoanOfficer =
                loanOfficerOptions.find((option) => option.id === selectedId) || null;
              setForm((prev) => ({
                ...prev,
                loanOfficerId: selectedId,
                loanOfficer: selectedLoanOfficer?.name || '',
              }));
            }}
            required
          >
            <option value="">Select primary loan officer...</option>
            {loanOfficerOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span
            className={
              highlightedMissingFields.has('secondaryLoanOfficerId')
                ? 'font-medium text-red-700'
                : 'text-slate-700 font-medium'
            }
          >
            Secondary Loan Officer *
          </span>
          <select
            className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
              highlightedMissingFields.has('secondaryLoanOfficerId')
                ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
            }`}
            value={form.secondaryLoanOfficerId}
            onChange={(event) => update('secondaryLoanOfficerId', event.target.value)}
            required
          >
            <option value="">Select secondary loan officer...</option>
            <option value={SECONDARY_LO_NA_VALUE}>N/A</option>
            {loanOfficerOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <Input label="Arrive Loan Number" value={form.arriveLoanNumber} onChange={(v) => update('arriveLoanNumber', v)} required invalid={highlightedMissingFields.has('arriveLoanNumber')} readOnly={Boolean(sourceLoanId)} />
        <Input label="Borrower First Name" value={form.borrowerFirstName} onChange={(v) => update('borrowerFirstName', v)} required invalid={highlightedMissingFields.has('borrowerFirstName')} />
        <Input label="Borrower Last Name" value={form.borrowerLastName} onChange={(v) => update('borrowerLastName', v)} required invalid={highlightedMissingFields.has('borrowerLastName')} />
        <Input label="Borrower Phone" value={form.borrowerPhone} onChange={(v) => update('borrowerPhone', v)} required invalid={highlightedMissingFields.has('borrowerPhone')} />
        <Input label="Borrower Email" value={form.borrowerEmail} onChange={(v) => update('borrowerEmail', v)} required invalid={highlightedMissingFields.has('borrowerEmail')} />
        <Select label="Loan Type" value={form.loanType} onChange={(v) => update('loanType', v)} options={loanTypeOptions} required invalid={highlightedMissingFields.has('loanType')} />
        <Select label="Loan Program" value={form.loanProgram} onChange={(v) => update('loanProgram', v)} options={['Cash out', 'Rate and Term', 'IRRRL', 'Streamline', 'Purchase']} required invalid={highlightedMissingFields.has('loanProgram')} />
        <Input {...loanAmountField.props} label="Loan Amount" value={form.loanAmount} onChange={(v) => update('loanAmount', v)} required invalid={highlightedMissingFields.has('loanAmount')} />
        <Input label="Projected Revenue" value={form.projectedRevenue} onChange={(v) => update('projectedRevenue', v)} required invalid={highlightedMissingFields.has('projectedRevenue')} />
        <Input label="Home Value" value={form.homeValue} onChange={(v) => update('homeValue', v)} required invalid={highlightedMissingFields.has('homeValue')} />
        <Select label="AUS" value={form.aus} onChange={(v) => update('aus', v)} options={['DU', 'LP', 'Manual UW']} required invalid={highlightedMissingFields.has('aus')} />
        <Select label="Credit Report Type" value={form.creditReportType} onChange={(v) => update('creditReportType', v)} options={['Soft Check', 'Hard Report']} required invalid={highlightedMissingFields.has('creditReportType')} />
        <Select label="Channel" value={form.channel} onChange={(v) => update('channel', v)} options={['Broker', 'Correspondent']} required invalid={highlightedMissingFields.has('channel')} />
        <Select
          label="Investor"
          value={form.investor}
          onChange={(v) => update('investor', v)}
          options={investorOptions}
          required
          invalid={highlightedMissingFields.has('investor') || shouldHighlightInvestorImmediately}
        />
        <Select
          label="Lead Source"
          value={form.leadSource}
          onChange={(value) =>
            setForm((prev) => ({
              ...prev,
              leadSource: value,
              leadVendor: value === 'Lead Buy' ? prev.leadVendor : '',
            }))
          }
          options={leadSourceOptions}
          required
          invalid={highlightedMissingFields.has('leadSource')}
        />
        {form.leadSource === 'Lead Buy' && (
          <Select
            label="Lead Vendor"
            value={form.leadVendor}
            onChange={(value) => update('leadVendor', value)}
            options={leadVendorOptions}
            required
            invalid={highlightedMissingFields.has('leadVendor')}
          />
        )}
        {isButtonInvestor && (
          <>
            <Input
              label="Run ID"
              value={form.runId}
              onChange={(v) => update('runId', v)}
              required
              invalid={highlightedMissingFields.has('runId')}
            />
            <Select
              label="Pricing Option"
              value={form.pricingOption}
              onChange={(v) => update('pricingOption', v)}
              options={buttonPricingOptions}
              required
              invalid={highlightedMissingFields.has('pricingOption')}
            />
          </>
        )}
          </div>
          <div
            ref={mimoRequiredFieldsRef}
            className="rounded-xl border border-slate-200 bg-slate-50 p-4"
          >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-900">MISMO Required Fields (Read-Only)</p>
            <p className="text-xs text-slate-600">
              These are auto-populated from MISMO and must be present before submission.
              Employer fields are required only when MISMO includes employment income.
            </p>
          </div>
        </div>
        {!mismoIncomeProfile.employmentFieldsRequired && mismoIncomeProfile.hasAnyIncomeItems && (
          <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700">
            Other Income/Loan Type detected in the MISMO File. Employer Fields Not Required.
          </div>
        )}
        {missingMismoLabels.length > 0 && (
          <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            Missing MISMO fields: {missingMismoLabels.join(', ')}. Re-upload MISMO after
            completing these in Arrive.
          </div>
        )}
        {hasButtonBorrowerEmailMatch && (
          <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {buttonBorrowerEmailMatchError}
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <>
            <ReadonlyRequiredField
              label="Employer Name"
              value={form.employerName}
              required={mismoIncomeProfile.employmentFieldsRequired}
              isMissing={missingReadonlyKeys.has('employerName')}
              onChange={
                sourceLoanId ? (value) => update('employerName', value) : undefined
              }
            />
            <ReadonlyRequiredField
              label="Employer Address"
              value={form.employerAddress}
              required={mismoIncomeProfile.employmentFieldsRequired}
              isMissing={missingReadonlyKeys.has('employerAddress')}
              onChange={
                sourceLoanId ? (value) => update('employerAddress', value) : undefined
              }
            />
            <ReadonlyRequiredField
              label="Employer - Duration in Line of Work"
              value={form.employerDurationLineOfWork}
              required={mismoIncomeProfile.employmentFieldsRequired}
              isMissing={missingReadonlyKeys.has('employerDurationLineOfWork')}
              onChange={
                sourceLoanId
                  ? (value) => update('employerDurationLineOfWork', value)
                  : undefined
              }
            />
            <ReadonlyRequiredField
              label="Year Built (Property)"
              value={form.yearBuiltProperty}
              isMissing={missingReadonlyKeys.has('yearBuiltProperty')}
              onChange={
                sourceLoanId ? (value) => update('yearBuiltProperty', value) : undefined
              }
            />
            <ReadonlyRequiredField
              label="Year Aquired"
              value={form.yearAquired}
              isMissing={missingReadonlyKeys.has('yearAquired')}
              onChange={
                sourceLoanId ? (value) => update('yearAquired', value) : undefined
              }
            />
            <ReadonlyRequiredField
              label="Manner in Which Title Will be Held"
              value={form.mannerInWhichTitleWillBeHeld}
              isMissing={missingReadonlyKeys.has('mannerInWhichTitleWillBeHeld')}
              onChange={
                sourceLoanId
                  ? (value) => update('mannerInWhichTitleWillBeHeld', value)
                  : undefined
              }
            />
            {isButtonInvestor && (
              <ReadonlyRequiredField
                label="Co Borrower's Email"
                value={form.coBorrowerEmail}
                required={false}
                isMissing={hasButtonBorrowerEmailMatch}
              />
            )}
          </>
        </div>
      </div>
          {isButtonInvestor && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4">
          <div className="mb-3">
            <p className="text-sm font-semibold text-blue-900">Button Required Attachments</p>
            <p className="text-xs text-blue-700">Upload all 3 files before submitting.</p>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <AttachmentRequiredCard
              label="Attach AVM"
              file={buttonFiles.avm}
              invalid={missingButtonAvm}
              onFileSelected={(file) => setButtonFiles((prev) => ({ ...prev, avm: file }))}
            />
            <AttachmentRequiredCard
              label="Attach Title Sheet"
              file={buttonFiles.titleSheet}
              invalid={missingButtonTitleSheet}
              onFileSelected={(file) =>
                setButtonFiles((prev) => ({ ...prev, titleSheet: file }))
              }
            />
            <AttachmentRequiredCard
              label="Attach Pricing Sheet"
              file={buttonFiles.pricingSheet}
              invalid={missingButtonPricingSheet}
              onFileSelected={(file) =>
                setButtonFiles((prev) => ({ ...prev, pricingSheet: file }))
              }
            />
          </div>
            </div>
          )}
          <Textarea
            label="Notes / Special Instructions"
            value={form.notes}
            onChange={(v) => update('notes', v)}
            required={false}
          />

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="app-btn-primary disabled:opacity-70 disabled:cursor-not-allowed"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {isSubmitting ? 'Processing...' : 'Submit for Disclosures'}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function QcForm({
  documentPilot,
  submittingOfficer,
  onDocumentUploadBusy,
  isLoanOfficerAssistant,
  loanOfficerOptions,
  sourceLoanId,
  initialPrefill,
  onSubmitted,
  onStepChange,
  currentStep,
  onSubmissionOverlay,
}: {
  documentPilot: boolean;
  submittingOfficer?: { id: string; name: string };
  onDocumentUploadBusy: (busy: boolean) => void;
  isLoanOfficerAssistant: boolean;
  loanOfficerOptions: Array<{ id: string; name: string }>;
  sourceLoanId?: string;
  initialPrefill?: Record<string, unknown>;
  onSubmitted: () => void;
  onStepChange: (step: SubmissionStep) => void;
  currentStep: SubmissionStep;
  onSubmissionOverlay: (phase: null | 'submitting' | 'success') => void;
}) {
  const [documents, setDocuments] = useState(initialPilotPackage);
  const [leadershipExportGuid, setLeadershipExportGuid] = useState<string>();
  const officerChosenManually = useRef(Boolean(submittingOfficer || initialPrefill?.loanOfficerId));
  const importSequence = useRef(0);
  const attachedLoan = useRef<ReturnType<typeof leadershipDocumentIdentity> | null>(null);
  const [importBlockedByAttachments, setImportBlockedByAttachments] = useState(false);
  const [importPreview, setImportPreview] = useState<Array<{ label: string; value: string }>>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isParsingMismo, setIsParsingMismo] = useState(false);
  const [showValidationErrors, setShowValidationErrors] = useState(true);
  const [form, setForm] = useState(() =>
    initializePrefilledForm(
      {
        preApproved: '',
        loanOfficer: '',
        loanOfficerId: '',
        secondaryLoanOfficerId: '',
        borrowerFirstName: '',
        borrowerLastName: '',
        borrowerPhone: '',
        borrowerEmail: '',
        coBorrowerFirstName: '',
        coBorrowerLastName: '',
        coBorrowerPhone: '',
        coBorrowerEmail: '',
        arriveLoanNumber: '',
        channel: '',
        investor: '',
        leadSource: '',
        leadVendor: '',
        processingMethod: '',
        processingAssignmentGroup: '',
        processingAssignmentLabel: '',
        loanType: '',
        loanProgram: '',
        loanAmount: '',
        propertyStreet: '',
        propertyUnit: '',
        propertyCity: '',
        propertyState: '',
        propertyZip: '',
        propertyOccupancy: '',
        homeValue: '',
        yearBuiltProperty: '',
        yearAquired: '',
        mannerInWhichTitleWillBeHeld: '',
        cashBack: '',
        projectedRevenue: '',
        aus: '',
        creditReportType: '',
        uwmFreeCreditUsed: '',
        communityPropertyState: '',
        creditReportNotesExp: '',
        creditReportNotesEqf: '',
        creditReportNotesTui: '',
        titleCompany: '',
        appraisalWaiver: '',
        appraisalNeeded: '',
        appraisalNotes: '',
        notesGoals: '',
      },
      submittingOfficer ? { ...initialPrefill, loanOfficerId: submittingOfficer.id, loanOfficer: submittingOfficer.name } : initialPrefill,
    ),
  );
  const [importError, setImportError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const qcStep = currentStep;
  const submitLock = useRef(false);
  const [advancingToDocuments, setAdvancingToDocuments] = useState(false);
  const stagePanel = useRef<HTMLElement>(null);
  const { loanOfficerId, arriveLoanNumber, borrowerFirstName, borrowerLastName,
    propertyStreet, propertyUnit, propertyCity, propertyState, propertyZip } = form;
  const numberReady = documentPilot && qcStep === 3 && !!loanOfficerId && /^\d{1,15}$/.test(arriveLoanNumber.trim());
  const stageInput = useMemo(() => {
    if (!numberReady || ![borrowerFirstName, borrowerLastName, propertyStreet, propertyCity, propertyState, propertyZip].every(value => value.trim())) return null;
    return { loanOfficerId, arriveLoanNumber, leadershipExportGuid, borrowerFirstName, borrowerLastName,
      propertyStreet, propertyUnit, propertyCity, propertyState, propertyZip };
  }, [numberReady, loanOfficerId, arriveLoanNumber, leadershipExportGuid, borrowerFirstName,
    borrowerLastName, propertyStreet, propertyUnit, propertyCity, propertyState, propertyZip]);
  // Complete MISMO imports need only the full check. A partially filled form
  // can check the number early without receiving any borrower or stage data.
  const numberInput = useMemo(() => numberReady && !stageInput ? { loanOfficerId, arriveLoanNumber, leadershipExportGuid } : null,
    [numberReady, stageInput, loanOfficerId, arriveLoanNumber, leadershipExportGuid]);
  const numberCheck = useLeadershipSubmissionNumber(numberInput);
  const stage = useLeadershipSubmissionStage(stageInput);
  const currentCheck = stageInput ? stage : numberCheck;
  const waitingForStage = documentPilot && !(stage.result?.success && stage.result.eligible);

  function updateDocuments(next: PilotPackage) {
    if (next.items.some(item => item.files.length > 0)) {
      attachedLoan.current ??= leadershipDocumentIdentity({ ...form, leadershipExportGuid });
    } else {
      attachedLoan.current = null;
    }
    setDocuments(next);
  }

  const loanAmountField = useLoanAmountField(form.loanAmount);
  const update = (key: keyof typeof form, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const normalizedInvestor = form.investor.trim().toUpperCase();
  const investorSelectionInvalid = !isValidQcInvestorValue(form.investor);
  const shouldHighlightInvestorImmediately =
    investorSelectionInvalid && Boolean(form.arriveLoanNumber.trim() || form.borrowerFirstName.trim());
  const isOtherInvestor = normalizedInvestor === 'OTHER';

  const requiredEntryFields: ReadonlyArray<{ key: keyof typeof form; label: string }> = [
    { key: 'loanOfficerId', label: 'Primary Loan Officer' },
    { key: 'secondaryLoanOfficerId', label: 'Secondary Loan Officer' },
    ...(!documentPilot ? [{ key: 'preApproved', label: 'Pre-Approved Status in Arrive' }] as const : []),
    { key: 'borrowerFirstName', label: 'Borrower First Name' },
    { key: 'borrowerLastName', label: 'Borrower Last Name' },
    { key: 'borrowerPhone', label: 'Borrower Phone' },
    { key: 'borrowerEmail', label: 'Borrower Email' },
    { key: 'arriveLoanNumber', label: 'Arrive Loan Number' },
    { key: 'loanType', label: 'Loan Type' },
    { key: 'loanProgram', label: 'Loan Program' },
    { key: 'loanAmount', label: 'Loan Amount' },
    { key: 'propertyStreet', label: 'Subject Property Street' },
    { key: 'propertyCity', label: 'Subject Property City' },
    { key: 'propertyState', label: 'Subject Property State' },
    { key: 'propertyZip', label: 'Subject Property ZIP' },
    { key: 'cashBack', label: 'Cash Back' },
    { key: 'projectedRevenue', label: 'Projected Revenue' },
    { key: 'aus', label: 'AUS' },
    { key: 'creditReportType', label: 'Credit Report Type' },
    { key: 'channel', label: 'Channel' },
    { key: 'investor', label: 'Investor' },
    { key: 'leadSource', label: 'Lead Source' },
    ...(form.leadSource === 'Lead Buy'
      ? ([{ key: 'leadVendor', label: 'Lead Vendor' }] as const)
      : []),
    { key: 'uwmFreeCreditUsed', label: 'UWM free credit used' },
    { key: 'communityPropertyState', label: 'Community Property State' },
    { key: 'titleCompany', label: 'Title' },
    { key: 'appraisalWaiver', label: 'Appraisal Waiver' },
    { key: 'appraisalNeeded', label: 'Appraisal Needed?' },
    { key: 'appraisalNotes', label: 'Appraisal Notes' },
  ];
  const missingEntryKeys = new Set<keyof typeof form>(
    requiredEntryFields
      .filter(({ key }) => {
        if (key === 'investor') return investorSelectionInvalid;
        return !String(form[key] ?? '').trim();
      })
      .map(({ key }) => key)
  );
  const highlightedMissingFields = new Set<keyof typeof form>();
  if (showValidationErrors) {
    for (const key of missingEntryKeys) highlightedMissingFields.add(key);
    if (isOtherInvestor && !form.notesGoals.trim()) highlightedMissingFields.add('notesGoals');
  }
  const selectedProcessingMethod = form.processingMethod as ProcessingMethod | '';
  const canContinueFromProcessingMethod =
    selectedProcessingMethod === PROCESSING_METHOD_SELF_PROCESSED ||
    selectedProcessingMethod === PROCESSING_METHOD_THIRD_PARTY ||
    (selectedProcessingMethod === PROCESSING_METHOD_IN_HOUSE &&
      Boolean(form.processingAssignmentGroup));

  const selectProcessingMethod = (method: ProcessingMethod) => {
    setForm((prev) => {
      if (method === PROCESSING_METHOD_THIRD_PARTY) {
        return {
          ...prev,
          processingMethod: method,
          processingAssignmentGroup: PROCESSING_ASSIGNMENT_THIRD_PARTY,
          processingAssignmentLabel: getProcessingAssignmentLabel(
            PROCESSING_ASSIGNMENT_THIRD_PARTY
          ),
        };
      }
      if (method === PROCESSING_METHOD_SELF_PROCESSED) {
        return {
          ...prev,
          processingMethod: method,
          processingAssignmentGroup: '',
          processingAssignmentLabel: '',
        };
      }
      return {
        ...prev,
        processingMethod: method,
        processingAssignmentGroup: '',
        processingAssignmentLabel: '',
      };
    });
  };

  const selectInHouseProcessor = (assignmentGroup: string, assignmentLabel: string) => {
    setForm((prev) => ({
      ...prev,
      processingAssignmentGroup: assignmentGroup,
      processingAssignmentLabel: assignmentLabel,
    }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLock.current || isSubmitting || uploadBusy || (documentPilot && qcStep < 3)) return;
    setSubmitError('');
    setShowValidationErrors(true);

    if (!loanAmountField.validate()) return;
    const missingEntryLabels = requiredEntryFields
      .filter(({ key }) => {
        if (key === 'investor') return investorSelectionInvalid;
        return !String(form[key] ?? '').trim();
      })
      .map(({ label }) => label);
    if (!form.processingMethod) {
      missingEntryLabels.push('Processing Method');
    }
    if (
      form.processingMethod === PROCESSING_METHOD_IN_HOUSE &&
      !form.processingAssignmentGroup
    ) {
      missingEntryLabels.push('In-House Processor');
    }
    if (isOtherInvestor && !form.notesGoals.trim()) {
      missingEntryLabels.push('Notes / Goals');
    }
    if (missingEntryLabels.length > 0) {
      setSubmitError(
        `Please complete required fields before submitting: ${missingEntryLabels.join(', ')}.`
      );
      window.alert(
        `Please complete required fields before submitting: ${missingEntryLabels.join(', ')}.`
      );
      return;
    }

    if (documentPilot && attachedLoan.current && !sameLeadershipDocumentLoan(attachedLoan.current, { ...form, leadershipExportGuid })) {
      setSubmitError('The attachments belong to the original loan. Restore its details or close this form and start a new test submission.');
      return;
    }
    if (documentPilot && qcStep !== 4) {
      submitLock.current = true;
      setAdvancingToDocuments(true);
      try {
        const latest = await stage.check();
        if (latest?.success && latest.eligible) onStepChange(4);
        else stagePanel.current?.focus();
      } finally {
        submitLock.current = false;
        setAdvancingToDocuments(false);
      }
      return;
    }
    if (documentPilot) {
      const documentError = pilotSubmissionError(documents);
      if (documentError) { setSubmitError(documentError); return; }
    }
    submitLock.current = true;
    setIsSubmitting(true);
    onSubmissionOverlay('submitting');

    let res: Awaited<ReturnType<typeof createSubmissionTask>>;
    try {
      res = await (documentPilot ? createLeadershipTestSubmission : createSubmissionTask)({
        submissionType: 'QC',
        processingDocuments: documentPilot ? documents.items : undefined,
        ...(documentPilot && leadershipExportGuid && { leadershipExportGuid }),
        sourceLoanId,
        loanOfficerName: form.loanOfficer,
        loanOfficerId: form.loanOfficerId || undefined,
        secondaryLoanOfficerId:
          form.secondaryLoanOfficerId === SECONDARY_LO_NA_VALUE
            ? null
            : form.secondaryLoanOfficerId || undefined,
        borrowerFirstName: form.borrowerFirstName,
        borrowerLastName: form.borrowerLastName,
        borrowerPhone: form.borrowerPhone,
        borrowerEmail: form.borrowerEmail,
        arriveLoanNumber: form.arriveLoanNumber,
        loanAmount: form.loanAmount,
        notes: form.notesGoals,
        submissionData: form,
      });
    } catch (error) {
      console.error(error);
      setSubmitError('Failed to submit Processing task.');
      submitLock.current = false;
      setIsSubmitting(false);
      onSubmissionOverlay(null);
      return;
    }

    if (!res.success) {
      setSubmitError(res.error || 'Failed to submit Processing task.');
      if (documentPilot && 'stageCheckFailed' in res && res.stageCheckFailed) {
        onStepChange(3);
        window.requestAnimationFrame(() => stagePanel.current?.focus());
      }
      submitLock.current = false;
      setIsSubmitting(false);
      onSubmissionOverlay(null);
      return;
    }

    onSubmitted();
  };

  const handleFileUpload = async (file: File | null) => {
    if (!file) return;
    const upload = ++importSequence.current;
    setIsParsingMismo(true);
    try {
      const text = await file.text();
      if (upload !== importSequence.current) return;
      const prefill = parseMismoXml(text, file.name, documentPilot);
      if (documentPilot) {
        if (attachedLoan.current && !sameLeadershipDocumentLoan(attachedLoan.current, prefill)) {
          setImportBlockedByAttachments(true);
          setImportError('This export could not be matched to the loan with attached documents. Return to the original submission, or close this form and start a new test for another loan.');
          return;
        }
        setImportBlockedByAttachments(false);
        const amount = prefill.loanAmount?.trim();
        const amountLabel = amount && Number.isFinite(Number(amount))
          ? Number(amount).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0 })
          : amount;
        const preview = [
          { label: 'Borrower', value: [prefill.borrowerFirstName, prefill.borrowerLastName].filter(Boolean).join(' ') },
          { label: 'Arive #', value: prefill.arriveLoanNumber || '' },
          { label: 'Loan amount', value: amountLabel || '' },
          { label: 'Subject property', value: [
            [prefill.propertyStreet, prefill.propertyUnit].filter(Boolean).join(' '), prefill.propertyCity,
            [prefill.propertyState, prefill.propertyZip].filter(Boolean).join(' '),
          ].filter(Boolean).join(', ') },
        ].filter(field => field.value);
        const otherFields = Object.entries(prefill).filter(([key, value]) => key in form && typeof value === 'string' && value.trim());
        if (!preview.length && !otherFields.length) {
          setImportError('This XML contains no recognizable borrower, loan or property details. Choose the MISMO 3.4 loan export and try again.');
          return;
        }
        setImportPreview(preview);
      }
      setLeadershipExportGuid(prefill.leadershipExportGuid);
      setImportError('');
      setForm(prev => {
        const next = { ...prev };
        for (const field of processingMismoFields) next[field] = prefill[field] || (documentPilot ? '' : prev[field]);
        if (!sourceLoanId) next.arriveLoanNumber = prefill.arriveLoanNumber || '';
        if (documentPilot && !officerChosenManually.current) {
          next.loanOfficerId = '';
          next.loanOfficer = '';
        }
        return next;
      });
      if (documentPilot && prefill.leadershipOfficerEmail && !officerChosenManually.current) {
        void resolveLeadershipMismoOfficer(prefill.leadershipOfficerEmail).then(id => {
          const officer = id && loanOfficerOptions.find(option => option.id === id);
          if (!officer || upload !== importSequence.current || officerChosenManually.current) return;
          setForm(prev => ({ ...prev, loanOfficerId: officer.id, loanOfficer: officer.name }));
        }).catch(() => { /* The authorized selector remains available for manual entry. */ });
      }
      onStepChange(2);
    } catch {
      if (upload !== importSequence.current) return;
      setImportError('Could not read this MISMO file. Please verify the XML export.');
      onStepChange(1);
    } finally {
      if (upload === importSequence.current) setIsParsingMismo(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {qcStep === 1 ? (
        <>
        <DisclosureMismoStep
          onFileSelected={handleFileUpload}
          isParsing={isParsingMismo}
          importError={importError}
          tone="violet"
        />
        {documentPilot && importBlockedByAttachments && <button type="button" className="app-btn-secondary" onClick={() => {
          setImportBlockedByAttachments(false);
          setImportError('');
          onStepChange(3);
        }}>Return to original submission</button>}
        </>
      ) : documentPilot && qcStep === 4 ? (
        <ProcessingDocumentsStep pkg={documents} target={{ loanOfficerId: form.loanOfficerId, arriveLoanNumber: form.arriveLoanNumber }} onChange={updateDocuments} busy={isSubmitting || uploadBusy} onBusyChange={value => { setUploadBusy(value); onDocumentUploadBusy(value); }} onBack={() => onStepChange(3)} error={submitError} />
      ) : qcStep === 2 ? (
        <ProcessingMethodStep
          importPreview={documentPilot ? importPreview : undefined}
          selectedMethod={selectedProcessingMethod}
          selectedAssignmentGroup={form.processingAssignmentGroup}
          onSelectMethod={selectProcessingMethod}
          onSelectInHouseProcessor={selectInHouseProcessor}
          onBack={() => onStepChange(1)}
          showBack={!sourceLoanId}
          onContinue={() => {
            if (!canContinueFromProcessingMethod) {
              setSubmitError('Please select a processing method before continuing.');
              return;
            }
            setSubmitError('');
            onStepChange(3);
          }}
          canContinue={canContinueFromProcessingMethod}
          error={submitError}
        />
      ) : (
        <>
      <fieldset disabled={advancingToDocuments} className="min-w-0 space-y-4">
      {documentPilot ? (
        <LeadershipSubmissionStage ready={!!stageInput} checking={stage.checking} result={stage.result}
          panelRef={stagePanel} onCheck={() => { setSubmitError(''); void stage.check(); }} />
      ) : <div
        className={`rounded-xl border p-4 ${
          form.preApproved === 'No' ||
          (showValidationErrors && highlightedMissingFields.has('preApproved'))
            ? 'border-rose-200 bg-rose-50/80'
            : 'border-slate-200 bg-slate-50/70'
        }`}
      >
        <RadioGroup
          label="Is Loan in Pre-Approved Status in Arrive?"
          value={form.preApproved}
          onChange={(v) => update('preApproved', v)}
          options={['Yes', 'No']}
          required
          invalid={highlightedMissingFields.has('preApproved')}
        />
        <p className="mt-1 text-xs font-medium text-slate-500">
          Required to continue.
        </p>
      </div>}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2 border-b border-slate-200 pb-2">
          <h3 className="text-sm font-black text-slate-900">Borrower and ownership</h3>
          <p className="text-xs font-medium text-slate-500">
            Confirm the primary contact and assigned Loan Officers.
          </p>
        </div>
        <label className="space-y-1 text-sm">
          <span
            className={
              highlightedMissingFields.has('loanOfficerId')
                ? 'font-medium text-red-700'
                : 'text-slate-700 font-medium'
            }
          >
            Primary Loan Officer *
          </span>
          <select
            className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
              highlightedMissingFields.has('loanOfficerId')
                ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
            }`}
            value={form.loanOfficerId}
            onChange={(event) => {
              officerChosenManually.current = true;
              const selectedId = event.target.value;
              const selectedLoanOfficer =
                loanOfficerOptions.find((option) => option.id === selectedId) || null;
              setForm((prev) => ({
                ...prev,
                loanOfficerId: selectedId,
                loanOfficer: selectedLoanOfficer?.name || '',
              }));
            }}
            disabled={Boolean(submittingOfficer)}
            required
          >
            <option value="">Select primary loan officer...</option>
            {loanOfficerOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span
            className={
              highlightedMissingFields.has('secondaryLoanOfficerId')
                ? 'font-medium text-red-700'
                : 'text-slate-700 font-medium'
            }
          >
            Secondary Loan Officer *
          </span>
          <select
            className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
              highlightedMissingFields.has('secondaryLoanOfficerId')
                ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
                : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
            }`}
            value={form.secondaryLoanOfficerId}
            onChange={(event) => update('secondaryLoanOfficerId', event.target.value)}
            required
          >
            <option value="">Select secondary loan officer...</option>
            <option value={SECONDARY_LO_NA_VALUE}>N/A</option>
            {loanOfficerOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <Input label="Borrower First Name" value={form.borrowerFirstName} onChange={(v) => update('borrowerFirstName', v)} required invalid={highlightedMissingFields.has('borrowerFirstName')} />
        <Input label="Borrower Last Name" value={form.borrowerLastName} onChange={(v) => update('borrowerLastName', v)} required invalid={highlightedMissingFields.has('borrowerLastName')} />
        <Input label="Borrower Phone" value={form.borrowerPhone} onChange={(v) => update('borrowerPhone', v)} required invalid={highlightedMissingFields.has('borrowerPhone')} />
        <Input label="Borrower Email" value={form.borrowerEmail} onChange={(v) => update('borrowerEmail', v)} required invalid={highlightedMissingFields.has('borrowerEmail')} />
        <Input label="Co-Borrower First Name" value={form.coBorrowerFirstName} onChange={(v) => update('coBorrowerFirstName', v)} />
        <Input label="Co-Borrower Last Name" value={form.coBorrowerLastName} onChange={(v) => update('coBorrowerLastName', v)} />
        <Input label="Co-Borrower Phone" value={form.coBorrowerPhone} onChange={(v) => update('coBorrowerPhone', v)} />
        <Input label="Co-Borrower Email" value={form.coBorrowerEmail} onChange={(v) => update('coBorrowerEmail', v)} />
        <div className="md:col-span-2 border-b border-slate-200 pb-2 pt-2">
          <h3 className="text-sm font-black text-slate-900">Loan and property</h3>
          <p className="text-xs font-medium text-slate-500">
            MISMO values are editable so incomplete exports can be corrected before submission.
          </p>
          {documentPilot && leadershipExportGuid && <p className="mt-1 text-xs font-medium text-slate-600">BISU matches the exported loan number and permanent file ID to Arive.</p>}
        </div>
        {documentPilot ? (
          <div>
            <Input label="Arive Loan Number" value={arriveLoanNumber} onChange={(v) => update('arriveLoanNumber', v)}
              required readOnly={Boolean(sourceLoanId)} describedBy="submission-number-check"
              invalid={highlightedMissingFields.has('arriveLoanNumber') || (!!arriveLoanNumber.trim() && !/^\d{1,15}$/.test(arriveLoanNumber.trim()))}
              onBlur={() => { if (!currentCheck.result) void currentCheck.check(); }} />
            <SubmissionNumberFeedback number={arriveLoanNumber} officerSelected={!!loanOfficerId} result={currentCheck.result}
              onRetry={() => { setSubmitError(''); void currentCheck.check(); }} />
          </div>
        ) : (
          <Input label="Arrive Loan Number" value={form.arriveLoanNumber} onChange={(v) => update('arriveLoanNumber', v)} required invalid={highlightedMissingFields.has('arriveLoanNumber')} readOnly={Boolean(sourceLoanId)} />
        )}
        <Select label="Loan Type" value={form.loanType} onChange={(v) => update('loanType', v)} options={loanTypeOptions} required invalid={highlightedMissingFields.has('loanType')} />
        <Select label="Loan Program" value={form.loanProgram} onChange={(v) => update('loanProgram', v)} options={['Cash out', 'Rate and Term', 'IRRRL', 'Streamline', 'Purchase']} required invalid={highlightedMissingFields.has('loanProgram')} />
        <Input {...loanAmountField.props} label="Loan Amount" value={form.loanAmount} onChange={(v) => update('loanAmount', v)} required invalid={highlightedMissingFields.has('loanAmount')} />
        <Input label="Subject Property Street" value={form.propertyStreet} onChange={(v) => update('propertyStreet', v)} required invalid={highlightedMissingFields.has('propertyStreet')} />
        <Input label="Unit / Apt" value={form.propertyUnit} onChange={(v) => update('propertyUnit', v)} />
        <Input label="Subject Property City" value={form.propertyCity} onChange={(v) => update('propertyCity', v)} required invalid={highlightedMissingFields.has('propertyCity')} />
        <Input
          label="Subject Property State"
          value={form.propertyState}
          onChange={(value) => update('propertyState', value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2))}
          placeholder="CA"
          required
          invalid={highlightedMissingFields.has('propertyState')}
        />
        <Input label="Subject Property ZIP" value={form.propertyZip} onChange={(v) => update('propertyZip', v.replace(/[^0-9-]/g, '').slice(0, 10))} required invalid={highlightedMissingFields.has('propertyZip')} />
        <Input label="Occupancy" value={form.propertyOccupancy} onChange={(v) => update('propertyOccupancy', v)} />
        <Input label="Estimated Property Value" value={form.homeValue} onChange={(v) => update('homeValue', v)} />
        <Input label="Year Built" value={form.yearBuiltProperty} onChange={(v) => update('yearBuiltProperty', v)} />
        <Input label="Year Acquired" value={form.yearAquired} onChange={(v) => update('yearAquired', v)} />
        <Input label="Title Will Be Held As" value={form.mannerInWhichTitleWillBeHeld} onChange={(v) => update('mannerInWhichTitleWillBeHeld', v)} />
        <div className="md:col-span-2 border-b border-slate-200 pb-2 pt-2">
          <h3 className="text-sm font-black text-slate-900">Processing and appraisal</h3>
          <p className="text-xs font-medium text-slate-500">
            Operational details used by the processor after the request is completed.
          </p>
        </div>
        <Input label="Cash Back" value={form.cashBack} onChange={(v) => update('cashBack', v)} required invalid={highlightedMissingFields.has('cashBack')} />
        <Input label="Projected Revenue" value={form.projectedRevenue} onChange={(v) => update('projectedRevenue', v)} required invalid={highlightedMissingFields.has('projectedRevenue')} />
        <Select
          label="Lead Source"
          value={form.leadSource}
          onChange={(value) =>
            setForm((prev) => ({
              ...prev,
              leadSource: value,
              leadVendor: value === 'Lead Buy' ? prev.leadVendor : '',
            }))
          }
          options={leadSourceOptions}
          required
          invalid={highlightedMissingFields.has('leadSource')}
        />
        {form.leadSource === 'Lead Buy' && (
          <Select
            label="Lead Vendor"
            value={form.leadVendor}
            onChange={(value) => update('leadVendor', value)}
            options={leadVendorOptions}
            required
            invalid={highlightedMissingFields.has('leadVendor')}
          />
        )}
        <Select label="AUS" value={form.aus} onChange={(v) => update('aus', v)} options={['DU', 'LP', 'Manual UW']} required invalid={highlightedMissingFields.has('aus')} />
        <Select label="Credit Report Type" value={form.creditReportType} onChange={(v) => update('creditReportType', v)} options={['Soft Check', 'Hard Report']} required invalid={highlightedMissingFields.has('creditReportType')} />
        <Select label="Channel" value={form.channel} onChange={(v) => update('channel', v)} options={['Broker', 'Correspondent']} required invalid={highlightedMissingFields.has('channel')} />
        <Select
          label="Investor"
          value={form.investor}
          onChange={(v) => update('investor', v)}
          options={qcInvestorOptions}
          required
          invalid={highlightedMissingFields.has('investor') || shouldHighlightInvestorImmediately}
        />
        <RadioGroup
          label="Was UWM free credit used?"
          value={form.uwmFreeCreditUsed}
          onChange={(v) => update('uwmFreeCreditUsed', v)}
          options={['Yes', 'No']}
          required
          invalid={highlightedMissingFields.has('uwmFreeCreditUsed')}
        />
        <RadioGroup
          label="Community Property State - is NBS credit pulled and in liabilities? (FHA/VA)"
          value={form.communityPropertyState}
          onChange={(v) => update('communityPropertyState', v)}
          options={['Yes', 'No']}
          required
          invalid={highlightedMissingFields.has('communityPropertyState')}
        />
        <CreditReportNotes
          label="Credit Report Notes (scores/bureaus used)"
          exp={form.creditReportNotesExp}
          eqf={form.creditReportNotesEqf}
          tui={form.creditReportNotesTui}
          onChange={(field, value) =>
            update(
              field === 'EXP'
                ? 'creditReportNotesExp'
                : field === 'EQF'
                ? 'creditReportNotesEqf'
                : 'creditReportNotesTui',
              value
            )
          }
        />
        <Select label="Title" value={form.titleCompany} onChange={(v) => update('titleCompany', v)} options={['Acrisure', 'Unisource', 'BCHH', 'ServiceLink', 'Other']} required invalid={highlightedMissingFields.has('titleCompany')} />
        <RadioGroup
          label="Appraisal Waiver"
          value={form.appraisalWaiver}
          onChange={(v) => update('appraisalWaiver', v)}
          options={['Yes', 'No']}
          required
          invalid={highlightedMissingFields.has('appraisalWaiver')}
        />
        <RadioGroup
          label="Appraisal Needed?"
          value={form.appraisalNeeded}
          onChange={(v) => update('appraisalNeeded', v)}
          options={['Yes', 'No']}
          required
          invalid={highlightedMissingFields.has('appraisalNeeded')}
        />
      </div>
      <Textarea
        label="Appraisal Notes"
        value={form.appraisalNotes}
        onChange={(v) => update('appraisalNotes', v)}
        required
        invalid={highlightedMissingFields.has('appraisalNotes')}
      />
      <Textarea
        label="Notes / Goals"
        value={form.notesGoals}
        onChange={(v) => update('notesGoals', v)}
        required={isOtherInvestor}
        invalid={highlightedMissingFields.has('notesGoals')}
      />
      {submitError && (
        <p className="text-sm rounded-lg border border-red-200 bg-red-50 text-red-700 px-3 py-2">
          {submitError}
        </p>
      )}

      {waitingForStage && !advancingToDocuments && (
        <p className="text-sm text-slate-600">Documents are locked until the loan qualifies.{' '}
          <button type="button" className="font-semibold text-violet-700 underline" onClick={() => stagePanel.current?.focus()}>
            View Arive status
          </button>
        </p>
      )}
      <div className="flex justify-between gap-3 pt-2">
        <button
          type="button"
          onClick={() => onStepChange(2)}
          disabled={isSubmitting}
          className="app-btn-secondary disabled:cursor-not-allowed disabled:opacity-70"
        >
          Back
        </button>
        <button
          type="submit"
          disabled={isSubmitting || waitingForStage}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-70"
        >
          {(isSubmitting || advancingToDocuments) && <Loader2 className="w-4 h-4 animate-spin" />}
          {advancingToDocuments ? 'Verifying Arive status…' : isSubmitting ? 'Processing...' : documentPilot ? 'Continue to documents' : 'Submit for Processing'}
        </button>
      </div>
      </fieldset>
        </>
      )}
    </form>
  );
}

function ProcessingMethodStep({
  importPreview,
  selectedMethod,
  selectedAssignmentGroup,
  onSelectMethod,
  onSelectInHouseProcessor,
  onBack,
  onContinue,
  canContinue,
  error,
  showBack = true,
}: {
  importPreview?: Array<{ label: string; value: string }>;
  selectedMethod: ProcessingMethod | '';
  selectedAssignmentGroup: string;
  onSelectMethod: (method: ProcessingMethod) => void;
  onSelectInHouseProcessor: (assignmentGroup: string, assignmentLabel: string) => void;
  onBack: () => void;
  onContinue: () => void;
  canContinue: boolean;
  error: string;
  showBack?: boolean;
}) {
  const methodIconByValue: Record<ProcessingMethod, React.ComponentType<{ className?: string }>> = {
    [PROCESSING_METHOD_IN_HOUSE]: Building2,
    [PROCESSING_METHOD_THIRD_PARTY]: Handshake,
    [PROCESSING_METHOD_SELF_PROCESSED]: UserCheck,
  };
  const assignmentOptions = useProcessingAssignmentOptions();
  const inHouseOptions = getProcessingAssignmentOptionsForMethod(
    PROCESSING_METHOD_IN_HOUSE,
    assignmentOptions ?? []
  );

  return (
    <div className="space-y-5">
      {importPreview && (
        <section aria-label="MISMO import summary" className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
          <p role="status" className="flex items-center gap-2 text-sm font-semibold text-emerald-900"><CheckCircle aria-hidden="true" className="h-4 w-4" />Imported from MISMO</p>
          <dl className="mt-2 grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
            {importPreview.map(field => <div key={field.label} className="min-w-0"><dt className="text-xs text-slate-600">{field.label}</dt><dd className="break-words text-sm font-medium text-slate-950">{field.value}</dd></div>)}
          </dl>
          <p className="mt-2 text-xs text-slate-700">Choose a processing method to review the populated fields in Processing Details.</p>
        </section>
      )}
      <div className="rounded-2xl border border-violet-200 bg-gradient-to-br from-violet-50 via-white to-blue-50 p-5">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-700">
          Step 2
        </p>
        <h3 className="mt-2 text-xl font-bold text-slate-950">
          Select Processing Method
        </h3>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
          Choose how this file should be processed. This controls which JR processors can see
          the request in their task queue.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {PROCESSING_METHOD_OPTIONS.map((option) => {
          const Icon = methodIconByValue[option.value];
          const selected = selectedMethod === option.value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onSelectMethod(option.value)}
              className={`group rounded-2xl border p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${
                selected
                  ? 'border-violet-400 bg-violet-50 ring-2 ring-violet-200'
                  : 'border-slate-200 bg-white hover:border-violet-200'
              }`}
            >
              <span
                className={`inline-flex h-11 w-11 items-center justify-center rounded-2xl ${
                  selected
                    ? 'bg-violet-600 text-white'
                    : 'bg-slate-100 text-slate-600 group-hover:bg-violet-100 group-hover:text-violet-700'
                }`}
              >
                <Icon className="h-5 w-5" />
              </span>
              <span className="mt-4 block text-base font-bold text-slate-950">
                {option.label}
              </span>
              <span className="mt-1 block text-sm leading-5 text-slate-600">
                {option.description}
              </span>
            </button>
          );
        })}
      </div>

      {selectedMethod === PROCESSING_METHOD_IN_HOUSE && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
          <p className="text-sm font-bold text-slate-900">Choose In-House Processor</p>
          <p className="mt-1 text-sm text-slate-600">
            This selection determines which JR processors are allowed to receive the file.
          </p>
          {assignmentOptions === null ? (
            <p className="mt-3 inline-flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading processors...
            </p>
          ) : inHouseOptions.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">
              No active Sr Processors are available right now.
            </p>
          ) : null}
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {inHouseOptions.map((option) => {
              const selected = selectedAssignmentGroup === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => onSelectInHouseProcessor(option.value, option.label)}
                  className={`rounded-xl border p-4 text-left transition-colors ${
                    selected
                      ? 'border-violet-400 bg-white ring-2 ring-violet-200'
                      : 'border-slate-200 bg-white hover:border-violet-300'
                  }`}
                >
                  <span className="text-sm font-bold text-slate-950">{option.label}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-600">
                    Route this file to the JR processors assigned to {option.label}&apos;s files.
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedMethod && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <span className="font-semibold">Selected:</span>{' '}
          {getProcessingMethodLabel(selectedMethod)}
          {selectedAssignmentGroup
            ? ` - ${getProcessingAssignmentLabel(selectedAssignmentGroup, assignmentOptions ?? undefined)}`
            : ''}
        </div>
      )}

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="flex justify-between gap-3 pt-2">
        {showBack ? (
          <button type="button" onClick={onBack} className="app-btn-secondary">
            Back
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={onContinue}
          disabled={!canContinue}
          className="inline-flex items-center justify-center rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Continue to Processing Details
        </button>
      </div>
    </div>
  );
}

function SectionTitle({ title }: { title: string }) {
  return <h3 className="text-sm font-semibold text-slate-900">{title}</h3>;
}

function DisclosureMismoStep({
  onFileSelected,
  isParsing,
  importError,
  tone = 'blue',
  onSkipMismo,
}: {
  onFileSelected: (file: File | null) => void | Promise<void>;
  isParsing: boolean;
  importError: string;
  tone?: 'blue' | 'violet' | 'green';
  onSkipMismo?: () => void;
}) {
  const [dragActive, setDragActive] = useState(false);
  const [selectedName, setSelectedName] = useState('');

  const handlePickedFile = async (file: File | null) => {
    if (!file) return;
    setSelectedName(file.name);
    await onFileSelected(file);
  };

  const accentBorderClass =
    tone === 'green'
      ? 'border-emerald-400 bg-emerald-50'
      : tone === 'violet'
      ? 'border-violet-400 bg-violet-50'
      : 'border-blue-400 bg-blue-50';
  const accentIconClass =
    tone === 'green'
      ? 'bg-emerald-100 text-emerald-700'
      : tone === 'violet'
      ? 'bg-violet-100 text-violet-700'
      : 'bg-blue-100 text-blue-700';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle title="Step 1) Upload MISMO 3.4 File" />
        {onSkipMismo && (
          <button
            type="button"
            className="app-btn-secondary h-8 px-3 text-xs"
            onClick={onSkipMismo}
          >
            Skip MISMO
          </button>
        )}
      </div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const file = e.dataTransfer.files?.[0] || null;
          void handlePickedFile(file);
        }}
        className={`rounded-2xl border-2 border-dashed p-8 transition ${
          dragActive
            ? accentBorderClass
            : 'border-slate-300 bg-gradient-to-br from-slate-50 to-white'
        }`}
      >
        <div className="mx-auto max-w-xl text-center">
          <span className={`mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl ${accentIconClass}`}>
            <Upload className="h-6 w-6" />
          </span>
          <p className="mt-3 text-base font-semibold text-slate-900">
            Drag and drop MISMO 3.4 XML here
          </p>
          <p className="mt-1 text-sm text-slate-500">
            or choose a file to auto-fill submission details
          </p>
          <label className="mt-5 inline-flex cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50">
            Choose File
            <input
              type="file"
              accept=".xml,text/xml,application/xml"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] || null;
                void handlePickedFile(file);
              }}
            />
          </label>
          <p className="mt-3 text-xs font-medium text-slate-500">
            Accepted format: .xml (MISMO 3.4)
          </p>
          {(selectedName || isParsing) && (
            <p className="mt-2 text-xs font-semibold text-slate-700">
              {isParsing ? 'Importing MISMO file...' : `Selected: ${selectedName}`}
            </p>
          )}
        </div>
      </div>
      {importError && (
        <p className="text-xs text-red-600">{importError}</p>
      )}
    </div>
  );
}

function FileUpload({ onFileSelected }: { onFileSelected: (file: File | null) => void }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
        Upload MISMO 3.4 (.xml) to auto-fill
      </span>
      <div className="mt-2 flex items-center gap-3">
        <input
          type="file"
          accept=".xml"
          onChange={(e) => onFileSelected(e.target.files?.[0] || null)}
          className="text-sm text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200"
        />
      </div>
    </label>
  );
}

function AttachmentRequiredCard({
  label,
  file,
  invalid = false,
  onFileSelected,
}: {
  label: string;
  file: File | null;
  invalid?: boolean;
  onFileSelected: (file: File | null) => void;
}) {
  return (
    <label
      className={`block rounded-xl border bg-white p-3 shadow-sm cursor-pointer hover:shadow ${
        invalid ? 'border-red-300 bg-red-50/60' : 'border-slate-200 hover:border-blue-300'
      }`}
    >
      <div className="mb-2 flex items-center gap-2">
        <span
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${
            invalid ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'
          }`}
        >
          <FileText className="h-4 w-4" />
        </span>
        <span className={`text-sm font-semibold ${invalid ? 'text-red-700' : 'text-slate-900'}`}>
          {label}
        </span>
      </div>
      <div
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
          invalid
            ? 'border-red-300 bg-red-50 text-red-700'
            : 'border-slate-200 bg-slate-50 text-slate-700'
        }`}
      >
        <Upload className="h-3.5 w-3.5" />
        {file ? 'Replace File' : 'Upload File'}
      </div>
      <p className={`mt-2 truncate text-xs ${invalid ? 'text-red-600' : 'text-slate-500'}`}>
        {file ? file.name : 'No file selected'}
      </p>
      <input
        type="file"
        accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
        className="hidden"
        onChange={(e) => onFileSelected(e.target.files?.[0] || null)}
      />
    </label>
  );
}

function ReadonlyRequiredField({
  label,
  value,
  required = true,
  isMissing = false,
  onChange,
}: {
  label: string;
  value: string;
  required?: boolean;
  isMissing?: boolean;
  onChange?: (value: string) => void;
}) {
  return (
    <label className="space-y-1 text-sm">
      <span className={isMissing ? 'font-medium text-red-700' : 'text-slate-700 font-medium'}>
        {label}
        {required ? ' *' : ' (Optional)'}
      </span>
      <input
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        readOnly={!onChange}
        disabled={!onChange}
        placeholder={onChange ? 'Enter required value' : 'Populated from MISMO import'}
        className={`w-full rounded-lg px-3 py-2 text-sm ${
          isMissing
            ? 'border border-red-300 bg-red-50 text-red-700'
            : onChange
            ? 'border border-slate-300 bg-white text-slate-900'
            : 'cursor-not-allowed border border-slate-200 bg-slate-100 text-slate-600'
        }`}
      />
    </label>
  );
}

function useLoanAmountField(value: string) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [touched, setTouched] = useState(false);
  const parsed = parseLoanAmount(value);

  return {
    validate() {
      if (parsed.success) return true;
      setTouched(true);
      inputRef.current?.focus();
      return false;
    },
    props: {
      inputRef,
      onBlur: () => setTouched(true),
      error: touched && !parsed.success ? parsed.error : undefined,
      inputMode: 'decimal' as const,
    },
  };
}

function Input({
  inputRef,
  inputMode,
  error,
  label,
  value,
  onChange,
  onBlur,
  describedBy,
  required,
  invalid,
  placeholder,
  readOnly = false,
}: {
  inputRef?: React.Ref<HTMLInputElement>;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  error?: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  describedBy?: string;
  required?: boolean;
  invalid?: boolean;
  placeholder?: string;
  readOnly?: boolean;
}) {
  const errorId = React.useId();
  const hasError = invalid || !!error;
  return (
    <label className="space-y-1 text-sm">
      <span className={hasError ? 'font-medium text-red-700' : 'text-slate-700 font-medium'}>
        {label}
        {required ? ' *' : ''}
      </span>
      <input
        ref={inputRef}
        inputMode={inputMode}
        aria-invalid={hasError || undefined}
        className={`w-full rounded-lg bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
          hasError
            ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
            : 'border border-slate-200 focus:border-blue-500 focus:ring-blue-500/20'
        }`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-describedby={error ? errorId : describedBy}
        required={required}
        placeholder={placeholder}
        readOnly={readOnly}
        aria-readonly={readOnly}
      />
      {error && <span id={errorId} role="alert" className="block text-xs font-medium text-red-700">{error}</span>}
    </label>
  );
}

function Textarea({
  label,
  value,
  onChange,
  required,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  invalid?: boolean;
}) {
  return (
    <label className="space-y-1 text-sm block">
      <span className={invalid ? 'font-medium text-red-700' : 'text-slate-700 font-medium'}>
        {label}
        {required ? ' *' : ''}
      </span>
      <textarea
        className={`w-full rounded-lg px-3 py-2 text-sm min-h-[96px] focus:outline-none focus:ring-2 ${
          invalid
            ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
            : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
        }`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
      />
    </label>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
  required,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  required?: boolean;
  invalid?: boolean;
}) {
  return (
    <label className="space-y-1 text-sm">
      <span className={invalid ? 'font-medium text-red-700' : 'text-slate-700 font-medium'}>
        {label}
        {required ? ' *' : ''}
      </span>
      <select
        className={`w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
          invalid
            ? 'border border-red-300 bg-red-50/40 text-red-900 focus:border-red-500 focus:ring-red-500/20'
            : 'border border-slate-200 bg-white focus:border-blue-500 focus:ring-blue-500/20'
        }`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
      >
        <option value="">Select...</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    </label>
  );
}

function RadioGroup({
  label,
  value,
  onChange,
  options,
  required,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  required?: boolean;
  invalid?: boolean;
}) {
  return (
    <div className="w-full min-w-0 space-y-1 text-sm">
      <span
        className={`block max-w-full break-words pr-1 leading-snug ${
          invalid ? 'font-medium text-red-700' : 'font-medium text-slate-700'
        }`}
      >
        {label}
        {required ? ' *' : ''}
      </span>
      <div
        className={`w-full min-w-0 rounded-lg border px-3 py-2 ${
          invalid ? 'border-red-300 bg-red-50/40' : 'border-slate-200 bg-white'
        }`}
      >
        <div className="flex flex-wrap gap-4">
        {options.map((opt) => (
          <label key={opt} className="inline-flex items-center gap-2 text-slate-600">
            <input
              type="radio"
              name={label}
              value={opt}
              checked={value === opt}
              onChange={(e) => onChange(e.target.value)}
              required={required}
            />
            {opt}
          </label>
        ))}
        </div>
      </div>
    </div>
  );
}

function CreditReportNotes({
  label,
  exp,
  eqf,
  tui,
  onChange,
}: {
  label: string;
  exp: string;
  eqf: string;
  tui: string;
  onChange: (field: 'EXP' | 'EQF' | 'TUI', value: string) => void;
}) {
  return (
    <div className="space-y-1 text-sm md:col-span-1">
      <span className="text-slate-700 font-medium block">{label}</span>
      <div className="grid grid-cols-3 gap-2">
        <input
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-center"
          placeholder="EXP"
          maxLength={3}
          value={exp}
          onChange={(e) => onChange('EXP', e.target.value)}
        />
        <input
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-center"
          placeholder="EQF"
          maxLength={3}
          value={eqf}
          onChange={(e) => onChange('EQF', e.target.value)}
        />
        <input
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-center"
          placeholder="TUI"
          maxLength={3}
          value={tui}
          onChange={(e) => onChange('TUI', e.target.value)}
        />
      </div>
    </div>
  );
}
