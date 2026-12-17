import { canViewTeamDirectory } from './teamAccess';

type Staff = { active: boolean; role: string; roles: string[] };
export function staffRoles(user: Staff) {
  const assigned = user.roles.length ? user.roles : [user.role];
  return [...new Set(assigned.filter(canViewTeamDirectory).map(role => role === 'ADMIN' ? 'ADMIN_III' : role))];
}

export function isMediaStaff(user: Staff): boolean {
  return user.active && staffRoles(user).length > 0;
}

// Retain the verified account's domain. A public website alias is not evidence
// of a matching Microsoft mailbox. Exclude service and non-person identities.
const nonPerson = new Set([
  'account', 'accounts', 'admin', 'admins', 'administrator', 'administrators', 'alert', 'alerts',
  'all', 'allstaff', 'allusers', 'automation', 'billing', 'bot', 'branch', 'careers', 'client',
  'clients', 'compliance', 'contact', 'demo', 'desk', 'dev', 'disclosure', 'disclosures',
  'distribution', 'dummy', 'example', 'fake', 'finance', 'globaladmin', 'group', 'hello', 'help',
  'helpdesk', 'hr', 'inbox', 'info', 'integration', 'it', 'lead', 'leads', 'loans', 'mail',
  'mailbox', 'marketing', 'media', 'mortgage', 'noreply', 'notification', 'notifications', 'office',
  'onboarding', 'operations', 'payroll', 'portal', 'processing', 'qa', 'reception', 'sales', 'sample',
  'service', 'services', 'shared', 'staff', 'support', 'system', 'team', 'teams', 'test', 'testing',
  'tester', 'training', 'unknown', 'user', 'users', 'webmaster',
]);
const reserved = (part: string) => nonPerson.has(part.toLowerCase().replace(/\d+$/, ''));

export function eligibleMediaMailbox(user: { name: string; email: string }): string | null {
  const email = user.email.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*@(?:bisuhomeloans|federalfirstlending)\.com$/.test(email)) return null;
  const alias = email.split('@')[0];
  const name = user.name.trim().split(/\s+/);
  if (alias.length > 64 || name.length < 2 || !/^[\p{L}\p{M} .’',-]+$/u.test(user.name.trim())) return null;
  if (name.some(reserved) || alias.split(/[._-]/).some(reserved) ||
      /^(?:admin|noreply|donotreply|test|shared|service|system|support|portal|demo|sample|svc|loanofficer)/.test(
        alias.replace(/[._-]/g, '')
      )) return null;
  return email;
}
