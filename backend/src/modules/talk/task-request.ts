/** Words that show the user themselves asked for a task (English and Hinglish messages both use them). */
const TASK_REQUEST_RE = /\b(task|tasks|ticket|tickets|issue|issues|card|todo|to-do|todos)\b/i;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether the user's own message asks for a task (or names the tool). Auto-send may create a task on the team's
 * board without a preview only then: a task the model came up with from other text it was shown (memory, an
 * email, a transcript) could have been planted there (prompt injection), so it is shown for approval first.
 */
export function userAskedForTask(userText: string, provider: string, toolName?: string): boolean {
  if (TASK_REQUEST_RE.test(userText)) return true;
  const names = [provider, toolName].filter((n): n is string => !!n).map(escapeRe);
  return new RegExp(`\\b(${names.join('|')})\\b`, 'i').test(userText);
}
