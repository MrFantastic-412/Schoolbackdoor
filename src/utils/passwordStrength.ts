export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password1!',
  'password12',
  'password123',
  'password123!',
  'p@ssword1',
  'p@ssw0rd',
  'qwerty123!',
  'qwerty1234!',
  'qwerty123',
  '12345678',
  '1234567890',
  '12345678!',
  '12345678a!',
  'admin123!',
  'admin12345!',
  'welcome1!',
  'welcome123!',
  'letmein1!',
  'letmein123!',
  'futastudent1!',
  'schoolbackdoor1!',
  'iloveyou1!',
  'iloveyou12!',
  'changeme1!',
  'changeme12!',
  'abc12345!',
  'abc123456!',
]);

export type PasswordStrengthLabel = 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong';

export interface PasswordStrengthCheck {
  id: 'minLength' | 'case' | 'number' | 'symbol';
  label: string;
  detail?: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  valid: boolean;
  error: string | null;
  warning: string | null;
  length: number;
  minLength: number;
  maxLength: number;
  remainingChars: number;
  minLengthProgress: number;
  score: 0 | 1 | 2 | 3 | 4;
  strengthLabel: PasswordStrengthLabel;
  checks: PasswordStrengthCheck[];
}

export function evaluatePasswordStrength(pwd: string, username?: string): PasswordStrengthResult {
  const length = pwd.length;
  const hasMinLen = length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
  const tooLong = length > PASSWORD_MAX_LENGTH;
  const hasUpper = /[A-Z]/.test(pwd);
  const hasLower = /[a-z]/.test(pwd);
  const hasBothCases = hasUpper && hasLower;
  const hasNumber = /[0-9]/.test(pwd);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(pwd);
  const isCommon = length > 0 && COMMON_WEAK_PASSWORDS.has(pwd.toLowerCase());
  const cleanUser = (username || '').replace(/^@/, '').trim().toLowerCase();
  const containsIdentity = cleanUser.length >= 4 && pwd.toLowerCase().includes(cleanUser);

  let error: string | null = null;
  if (!hasMinLen) {
    error = tooLong
      ? `Password must not exceed ${PASSWORD_MAX_LENGTH} characters.`
      : `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`;
  } else if (!hasUpper) {
    error = 'Include at least one uppercase letter.';
  } else if (!hasLower) {
    error = 'Include at least one lowercase letter.';
  } else if (!hasNumber) {
    error = 'Include at least one number.';
  } else if (!hasSymbol) {
    error = 'Include at least one symbol (e.g., !@#$%).';
  } else if (isCommon) {
    error = 'This password is too common. Choose a stronger combination.';
  } else if (containsIdentity) {
    error = 'Password cannot contain your username.';
  }

  let warning: string | null = null;
  if (isCommon) {
    warning = 'This password is too common — choose a unique phrase or combination.';
  } else if (containsIdentity) {
    warning = 'Avoid including your @username inside your password.';
  } else if (tooLong) {
    warning = `Maximum length is ${PASSWORD_MAX_LENGTH} characters.`;
  }

  const complexityCount =
    (hasUpper ? 1 : 0) + (hasLower ? 1 : 0) + (hasNumber ? 1 : 0) + (hasSymbol ? 1 : 0);

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let strengthLabel: PasswordStrengthLabel = 'Too short';

  if (length === 0) {
    score = 0;
    strengthLabel = 'Too short';
  } else if (length < PASSWORD_MIN_LENGTH) {
    score = 0;
    strengthLabel = 'Too short';
  } else if (isCommon || containsIdentity || tooLong) {
    score = 1;
    strengthLabel = 'Weak';
  } else if (complexityCount < 3) {
    score = 1;
    strengthLabel = 'Weak';
  } else if (complexityCount === 3) {
    score = 2;
    strengthLabel = 'Fair';
  } else if (length >= 14) {
    score = 4;
    strengthLabel = 'Strong';
  } else {
    score = 3;
    strengthLabel = 'Good';
  }

  const remainingChars = Math.max(0, PASSWORD_MIN_LENGTH - length);
  const minLengthProgress = Math.min(1, length / PASSWORD_MIN_LENGTH);

  return {
    valid: error === null,
    error,
    warning,
    length,
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    remainingChars,
    minLengthProgress,
    score,
    strengthLabel,
    checks: [
      {
        id: 'minLength',
        label: '10+ characters',
        detail: length >= PASSWORD_MIN_LENGTH ? `${length} chars` : `${length}/${PASSWORD_MIN_LENGTH}`,
        met: hasMinLen,
      },
      { id: 'case', label: 'Uppercase & lowercase', met: hasBothCases },
      { id: 'number', label: 'Number', met: hasNumber },
      { id: 'symbol', label: 'Symbol (!@#$)', met: hasSymbol },
    ],
  };
}
