/**
 * Translates raw technical, network, database, or storage errors into
 * simple, calm, user-friendly messages that never expose internal details.
 */

const TECHNICAL_PATTERNS: Array<{ pattern: RegExp; message: string }> = [
  // Network / offline / fetch errors
  {
    pattern: /failed to fetch|networkerror|network request failed|load failed|err_internet|err_network|econnrefused|enotfound|offline/i,
    message: 'We could not connect right now. Please check your internet connection and try again.'
  },
  {
    pattern: /timeout|timed out|abort|aborted/i,
    message: 'That took a little too long. Please check your connection and try again.'
  },
  // Auth / session issues
  {
    pattern: /jwt|token expired|session expired|not authenticated|authentication session|invalid refresh token|auth session missing/i,
    message: 'Your session has expired. Please sign in again to continue.'
  },
  {
    pattern: /invalid login credentials|invalid_credentials/i,
    message: 'Wrong login details. Please check your information and try again.'
  },
  {
    pattern: /email not confirmed|confirm email/i,
    message: 'Your account could not be activated right now. Please contact support for help.'
  },
  {
    pattern: /too many requests|rate limit|429/i,
    message: 'Too many attempts right now. Please wait a moment and try again.'
  },
  // Duplicate / conflict
  {
    pattern: /23505|duplicate key|unique constraint|already exists/i,
    message: 'This information is already registered. Please check and try again.'
  },
  // Database / RLS / SQL / Supabase / Edge Function / Storage internals
  {
    pattern: /supabase|vite_supabase|row-level security|\brls\b|42501|pgrst|postgres|postgrest|sql|migration|edge function|rpc|schema|relation .* does not exist|column .* does not exist|violates .* constraint|syntax error|bucket not found|accessdenied|storage permission|not initialized|not configured/i,
    message: 'Something went wrong on our end. Please try again in a moment.'
  },
  // HTTP status leaks
  {
    pattern: /\b(400|401|403|404|500|502|503|504)\b|internal server error|bad gateway|service unavailable/i,
    message: 'Our service is temporarily busy. Please try again in a moment.'
  }
];

const DEFAULT_FRIENDLY_ERROR = 'Something went wrong. Please try again in a moment.';

/**
 * Convert any error object or string into a clear, non-technical message.
 */
export function toFriendlyErrorMessage(
  error: unknown,
  fallback: string = DEFAULT_FRIENDLY_ERROR
): string {
  let raw = '';

  if (typeof error === 'string') {
    raw = error.trim();
  } else if (error && typeof error === 'object' && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string') {
      raw = msg.trim();
    }
  }

  if (!raw) {
    return fallback;
  }

  // Match known technical error patterns
  for (const { pattern, message } of TECHNICAL_PATTERNS) {
    if (pattern.test(raw)) {
      return message;
    }
  }

  // Guard against raw JSON / stack traces / code-like messages leaking through
  if (
    raw.startsWith('{') ||
    raw.startsWith('[') ||
    raw.includes('TypeError:') ||
    raw.includes('ReferenceError:') ||
    raw.includes('SyntaxError:') ||
    raw.includes('DOMException') ||
    raw.includes('at http') ||
    raw.includes('stack')
  ) {
    return fallback;
  }

  // Strip harsh technical prefixes if present
  const cleaned = raw
    .replace(/^⚠️\s*/u, '')
    .replace(/^(error|failed|warning|profile creation error|anti-cheat block)\s*:\s*/i, '')
    .trim();

  return cleaned || fallback;
}
