import type { UpdateErrorCategory } from './updateTracking.ts';

// Electron passes a Windows HRESULT description or a localized macOS
// UNUserNotificationCenter message. These native failures expose only text,
// so this adapter is the one module that maps their wording to a bounded category.
export function notificationErrorCategory(error: unknown): UpdateErrorCategory {
  const detail = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  if (/HRESULT: -21434(?:20143|20142|20140)\b|0x803E01(?:11|12|14)\b|not (?:allowed|authori[sz]ed)|permission|不允许|未授权|未允許|許可されて|허용되지/i.test(detail)) {
    return 'notification_disabled';
  }
  if (/HRESULT: -21434(?:20155|19896)\b|0x803E0(?:105|208)\b|platform is unavailable|proper privileges/i.test(detail)) return 'platform_unavailable';
  if (/HRESULT: -2143419897\b|0x803E0207\b|dropped without being displayed/i.test(detail)) return 'dropped';
  return 'other';
}
