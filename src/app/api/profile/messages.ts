import { AUTH_ERRORS } from '@/app/auth/messages';

/**
 * Fixed, app-authored texts for every profile API answer (S3.2b spec §2.6). Nothing the person
 * sent or a provider returned is ever echoed.
 */
export const PROFILE_ERRORS = {
  invalid_request: 'The request could not be read. Nothing was saved.',
  sign_in_required: 'Sign in required.',
  session_inactive: 'This session has ended. Sign in again; nothing was saved.',
  origin_refused: 'Same-origin requests required.',
  reauthenticate: 'Confirm your password to start fresh. Nothing was changed.',
  method_not_allowed: 'Method not allowed.',
  conflict: 'Your profile changed since this version was loaded. Nothing was saved.',
  too_large: 'This request is too large. Nothing was saved.',
  json_required: 'JSON required.',
  unsupported_schema: 'This profile version can’t be saved.',
  invalid_document: 'This profile isn’t valid, so it wasn’t saved.',
  provider_facts: 'Imported or verified account data can’t be saved here.',
  sensitive_content:
    'Something here looks like an account number or credential, so it wasn’t saved.',
  engine_rejected: 'This profile couldn’t be checked, so it wasn’t saved.',
  auth_unavailable: AUTH_ERRORS.auth_unavailable,
  profile_unavailable: 'Your profile can’t be loaded right now. Try again in a moment.',
  profile_unreadable: 'Your saved profile can’t be opened by this version of the app.',
  write_rolled_back: 'The save didn’t go through, and nothing was changed. Try again in a moment.',
  request_failed: 'Something went wrong before saving. Nothing was changed.',
  profile_unconfigured: 'Saving profiles isn’t available on this server. Nothing was changed.',
  outcome_unknown: 'We can’t tell whether this was saved. Your changes are still on this page.',
} as const;

export type ProfileErrorCode = keyof typeof PROFILE_ERRORS;
