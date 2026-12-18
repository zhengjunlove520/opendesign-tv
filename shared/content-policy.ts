export interface TrackingError {
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  authExpired?: unknown;
  billing?: { code?: unknown };
  message?: unknown;
  policyCategory?: unknown;
}

// Only the sidecar and web handle provider responses. Keep their parser out of Electron startup.
declare const __OPENTV_MAIN_PROCESS__: boolean;
export function trackingPolicy(error: unknown) {
  if (typeof __OPENTV_MAIN_PROCESS__ !== 'undefined' && __OPENTV_MAIN_PROCESS__) return;
  if (typeof error === 'string') return contentPolicyCategory(error);
  const record = error as TrackingError;
  // Provider errors can have a truncated or redacted message by this point.
  const category = record.policyCategory;
  if (category === 'input_policy_rejected' || category === 'output_policy_rejected' || category === 'content_policy') {
    return category;
  }
  // Let the text classifier handle a plain Error after checking cancellation, HTTP status and timeout.
  const message = error instanceof Error && typeof record.status !== 'number' && typeof record.statusCode !== 'number'
    ? undefined : record.message;
  return contentPolicyCategory([record.code, message].filter(v => typeof v === 'string').join(' '));
}

// Inspect provider codes before redaction. Never carry the original body into telemetry.
export function contentPolicyCategory(text: string) {
  const sides = new Set(Array.from(text.matchAll(/(?<![a-z0-9])(input|output)(?:[_\s-]*policy|(?:image|text|prompt|audio|video)?sensitivecontentdetected)/gi),
    match => match[1].toLowerCase()));
  if (sides.size === 1) return sides.has('input') ? 'input_policy_rejected' : 'output_policy_rejected';
  if (sides.size || /content[_\s-]*(policy|filter|moderation)|safety[_\s-]*(check|filter|violation|system)|moderation|sensitive[_\s-]*content|nsfw|violates?\s+.*policy/i.test(text)) {
    return 'content_policy';
  }
}
