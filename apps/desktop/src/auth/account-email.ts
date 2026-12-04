// The DinePOS account email given at first-run setup, kept on this terminal so Settings › Licence can fill it in.
// Only the email: the password is never stored anywhere (it goes once to the outlet server, which passes it to
// DinePOS Cloud; see apps/server/src/routes/licence-activation.ts).
const KEY = 'dinepos.accountEmail';

export function loadAccountEmail(): string {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveAccountEmail(email: string): void {
  try {
    window.localStorage.setItem(KEY, email.trim());
  } catch {
    /* storage unavailable: the email is simply typed again in Settings › Licence */
  }
}

/** A plain shape check before anything is sent; DinePOS Cloud decides whether the account exists. */
export const looksLikeEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
