import { z } from 'zod';
import { parseFieldPath } from '../mapping/field-path';
import { containsCredential, looksLikeCredential } from './workflow-json';

export const emailTextLimits = { subject: 200, text: 5_000 } as const;
export type EmailTextKind = keyof typeof emailTextLimits;
type PathSegments = Extract<ReturnType<typeof parseFieldPath>, { ok: true }>['segments'];
type TemplatePart = string | PathSegments;

export function parseEmailPath(path: string) {
  if (/[\r\n\u2028\u2029]/u.test(path)) return;
  const parsed = parseFieldPath(path);
  if (parsed.ok && !parsed.segments.some(segment => typeof segment === 'string' && containsCredential({ [segment]: null }))) {
    return parsed.segments;
  }
}

export function isSafeEmailText(value: string, kind: EmailTextKind) {
  const checked = kind === 'text' ? value.replace(/[\n\t]/g, '') : value;
  return !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(checked) &&
    !looksLikeCredential(value) && !/\b(?:nxwh_[A-Za-z0-9_-]{43}|re_[A-Za-z0-9_-]{12,})\b|v[0-9]{1,3}=[0-9a-f]{64}/i.test(value);
}

// Braces are reserved for placeholders. Token values are never parsed as templates.
export function parseEmailTemplate(template: string, kind: EmailTextKind): TemplatePart[] | undefined {
  if (!template.trim() || template.length > emailTextLimits[kind] || !isSafeEmailText(template, kind)) return;
  const parts: TemplatePart[] = [];
  let end = 0;
  let placeholders = 0;
  for (const match of template.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const literal = template.slice(end, match.index);
    const path = parseEmailPath(match[1]!.trim());
    if (!path || /[{}]/.test(literal) || ++placeholders > 16) return;
    parts.push(literal, path);
    end = match.index + match[0].length;
  }
  const tail = template.slice(end);
  if (/[{}]/.test(tail)) return;
  parts.push(tail);
  return parts;
}

const emailTemplate = (kind: EmailTextKind) => z.string().max(emailTextLimits[kind])
  .refine(value => parseEmailTemplate(value, kind) !== undefined, 'Use plain text and up to 16 valid field placeholders.');

export const emailAddressSchema = z.string().max(254).pipe(z.email())
  .refine(value => value.lastIndexOf('@') <= 64 && isSafeEmailText(value, 'subject'), 'Use a single email address.');

export const sendEmailConfigSchema = z.strictObject({
  recipientPath: z.string().max(256).refine(path => parseEmailPath(path) !== undefined, 'Use a valid recipient field path.'),
  subject: emailTemplate('subject'),
  text: emailTemplate('text'),
});

export type SendEmailConfig = z.infer<typeof sendEmailConfigSchema>;
