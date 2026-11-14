/**
 * For the opt-in connectivity check only (scripts/verify-gemini.ts --show-provider-error): Google's
 * error message for a failed fictional request, made safe to print. The app never prints it.
 * Anything shaped like a Google API key, and the configured key itself, are removed; control
 * characters are dropped; and the result is cut to 500 characters.
 */
export function redactProviderMessage(message: unknown, key: string | undefined): string | null {
  if (typeof message !== 'string' || !message.trim()) return null;
  let text = message;
  if (key && key.length >= 8) text = text.split(key).join('[redacted]');
  text = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}
