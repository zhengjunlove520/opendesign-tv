/// <reference types="vite/client" />
import { visibleInterval } from '@/utils/visibleInterval';
import { rechargeIntentUrl } from '@shared/link-billing';
import {
  buildFallbackPricingConfig,
  DEFAULT_FIRST_TOPUP_BONUS_PERCENT,
  DEFAULT_PRESETS_USD,
  DEFAULT_MIN_CUSTOM_USD,
  type OpenTvPricingCmsConfig,
  type RepeatBonusTier,
} from '@shared/prism-pricing';
import { apiFetch } from '../../api/transport';
import { external, getHost } from '../../host';
import { isHostChromeMode } from '../../utils/hostChrome';
import { createBalancePolling } from './balancePolling';
import { pricingText } from '../../i18n/pricing';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { createTrackingEntryId, trackEvent, trackUiClick } from '../../tracking/tracert';
import { pricingAmount, pricingContext } from '../../tracking/pricing';
import { hasRepeatOffer, type RechargeEligibility } from './eligibility';
import { repeatPercent } from './bonus';

export const amounts = [...DEFAULT_PRESETS_USD];
export const preview = import.meta.env.DEV && import.meta.env.MODE === 'pricing';
declare const __OPENTV_MOUNTED__: boolean;
const mounted = typeof __OPENTV_MOUNTED__ !== 'undefined' && __OPENTV_MOUNTED__;
export function canOpenPricingPage(standalone: boolean, hostChrome = false) {
  return !mounted && standalone && !hostChrome && !isHostChromeMode();
}
export const usd = (value: number) => '$' + value.toLocaleString('en-US', { maximumFractionDigits: 2 });
type Wallet = RechargeEligibility & {
  workspaceId: string;
  workspaceName: string;
  balanceCents: number;
  firstRechargeMaxUsd?: number;
  bonusCents?: Record<number, number>;
};
const scenario = preview ? new URLSearchParams(window.location.search).get('account') : null;
const guestPreview = scenario === 'guest';
const sample: Wallet = {
  workspaceId: 'preview', workspaceName: 'Personal workspace', balanceCents: 2000,
  firstTopUp: scenario !== 'repeat' && scenario !== 'inactive', bonusCents: {},
  repeatCampaign: scenario === 'repeat' ? { startsAt: '2000-01-01T00:00:00Z', endsBefore: '2100-01-01T00:00:00Z' } : undefined,
};

export interface OfferOptions {
  firstBonusPercent?: number;
  repeatTiers?: readonly RepeatBonusTier[];
}

export function useOffers(wallet?: Wallet, options?: OfferOptions) {
  const [now, setNow] = useState(Date.now);
  const campaign = wallet?.repeatCampaign;
  const firstBonusPercent = options?.firstBonusPercent ?? DEFAULT_FIRST_TOPUP_BONUS_PERCENT;
  const activeRepeatTiers = options?.repeatTiers;
  useEffect(() => {
    if (!campaign) return;
    return visibleInterval(() => setNow(Date.now()), 1000);
  }, [campaign]);
  const repeat = hasRepeatOffer(wallet, now);
  function bonusFor(amount: number) {
    if (!wallet) return undefined;
    if (wallet.firstTopUp && wallet.firstRechargeMaxUsd != null && amount > wallet.firstRechargeMaxUsd) return undefined;
    if (campaign && !repeat && !wallet.firstTopUp) return 0;
    const quoted = wallet.bonusCents?.[amount];
    if (quoted != null) return quoted;
    if (repeat) return Math.round(amount * repeatPercent(amount, activeRepeatTiers));
    if (wallet.firstTopUp && (preview || wallet.firstRechargeMaxUsd != null)) {
      return Math.round(amount * firstBonusPercent);
    }
    return wallet.firstTopUp ? undefined : 0;
  }
  return { repeat, bonusFor };
}

export function usePricingCms(locale: string): OpenTvPricingCmsConfig {
  const [loaded, setLoaded] = useState<{ locale: string; config: OpenTvPricingCmsConfig }>();
  useEffect(() => {
    const controller = new AbortController();
    apiFetch(`/pricing/config?locale=${encodeURIComponent(locale)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: OpenTvPricingCmsConfig | null) => {
        if (!controller.signal.aborted && data && Array.isArray(data.presetsUsd) && data.presetsUsd.length > 0) {
          setLoaded({ locale, config: data });
        }
      })
      .catch(() => {
        // fail-open: keep bundled fallback defaults when local server or Prism CMS is offline.
      });
    return () => controller.abort();
  }, [locale]);
  return loaded?.locale === locale ? loaded.config : buildFallbackPricingConfig('prod', locale);
}

type AccountIssue = 'expired' | 'forbidden' | 'workspaceChanged';
function accountIssue(status: number): AccountIssue | undefined {
  switch (status) {
    case 401: return 'expired';
    case 403: return 'forbidden';
    case 409: return 'workspaceChanged';
  }
}

type WalletIssue = AccountIssue | 'stale' | 'rateLimited' | 'network';
export type CheckoutIssue = 'popupBlocked' | 'unavailable' | 'failed' | 'rateLimited' | 'network' | 'loginFailed' | 'selectionInvalid' | 'workspaceRetry';

function loginInProgress(state: ReturnType<typeof useAppStore.getState>) {
  return state.loginPolling || state.loginNotice === 'starting';
}

function useWallet() {
  const loggingIn = useAppStore(loginInProgress);
  const account = useAppStore(s => s.accountStatus);
  const standalone = useAppStore(s => s.standalone);
  const toast = useAppStore(s => s.pushToast);
  const locale = useAppStore(s => s.locale);
  const t = pricingText(locale);
  const enabled = useAppStore(s => s.runtimeConfig.featureFlags.pricingPageEnabled) && canOpenPricingPage(standalone);
  const signedIn = preview ? !guestPreview : !!account?.signedIn;
  const workspaceConfirmationRequired = !preview && Boolean(account?.workspaceConfirmationRequired);
  const scope = signedIn ? account?.accountScope : undefined;
  const workspaceId = account?.workspaceId;
  const [result, setResult] = useState<{ scope: string; wallet?: Wallet; issue?: WalletIssue }>();
  const [pending, setPending] = useState<number | 'custom' | 'login'>();
  const [refreshing, setRefreshing] = useState(false);
  const lock = useRef(false);
  const polling = useRef<ReturnType<typeof createBalancePolling> | null>(null);
  const cached = !workspaceConfirmationRequired && scope && result?.scope === scope && result.wallet?.workspaceId === workspaceId
    ? result.wallet
    : undefined;
  const wallet = preview ? (guestPreview ? undefined : sample) : cached;
  const issue = preview || !signedIn ? undefined
    : workspaceConfirmationRequired || !scope || !workspaceId ? 'workspaceChanged'
    : result?.scope === scope ? result.issue : undefined;
  const stale = !!issue;
  useEffect(() => {
    setResult(undefined);
    setRefreshing(false);
    if (!enabled || preview || !scope || !workspaceId || workspaceConfirmationRequired) return;
    const controller = createBalancePolling({
      window, document,
      async refresh(signal) {
        setRefreshing(true);
        try {
          const res = await apiFetch('/billing/balance', {
            signal, headers: { 'X-OpenTV-Account-Scope': scope }, cache: 'no-store',
          });
          if (signal.aborted) return;
          const problem = accountIssue(res.status);
          if (problem) {
            setResult({ scope, issue: problem });
            return;
          }
          if (!res.ok) {
            setResult(prev => ({ scope, wallet: prev?.scope === scope ? prev.wallet : undefined,
              issue: res.status === 429 ? 'rateLimited' : 'stale' }));
            return;
          }
          const data: Wallet = await res.json();
          if (signal.aborted) return;
          if (data.workspaceId !== workspaceId || !Number.isSafeInteger(data.balanceCents)) {
            setResult({ scope, issue: data.workspaceId !== workspaceId ? 'workspaceChanged' : 'stale' });
            return;
          }
          setResult({ scope, wallet: data });
          return data.balanceCents;
        } catch (error) {
          if (!signal.aborted) setResult(prev => ({ scope, wallet: prev?.scope === scope ? prev.wallet : undefined,
            issue: error instanceof TypeError ? 'network' : 'stale' }));
        } finally {
          if (!signal.aborted) setRefreshing(false);
        }
      },
    });
    polling.current = controller;
    return () => {
      controller.dispose();
      polling.current = null;
    };
  }, [enabled, scope, workspaceId, workspaceConfirmationRequired]);

  async function signIn(source: number | 'custom' | 'login', entryId?: string): Promise<CheckoutIssue | undefined> {
    if (lock.current || loginInProgress(useAppStore.getState())) return;
    lock.current = true;
    setPending(source);
    try {
      const started = await useAppStore.getState().loginOpenDesign({
        hookId: 'pricing_modal_signin', entryId, inlineError: true,
      });
      if (!started) return 'loginFailed';
      polling.current?.refresh();
    } catch {
      return 'loginFailed';
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  async function checkout(amount: number, kind: 'preset' | 'custom', bonusCents?: number): Promise<CheckoutIssue | undefined> {
    if (!enabled || lock.current) return;
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(amount * 100) || amount < DEFAULT_MIN_CUSTOM_USD) return 'selectionInvalid';
    if (guestPreview) { toast(t.guest); return; }
    if (preview) { toast(t.demo.replace('{amount}', usd(amount))); return; }
    // Browser authorization can outlive the login POST and its local lock.
    if (!signedIn && loginInProgress(useAppStore.getState())) return;
    const entryId = createTrackingEntryId();
    const blocked = !wallet?.canRecharge || !scope || stale || workspaceConfirmationRequired;
    trackUiClick('pricing', 'top_up', {
      entry_id: entryId,
      ...pricingContext(signedIn, stale ? undefined : wallet),
      ...pricingAmount(kind, amount, bonusCents),
      next_step: !signedIn ? 'login' : blocked ? 'blocked' : 'amr',
      nav_target: signedIn && blocked ? 'none' : 'external',
    });
    if (!signedIn) return signIn(kind === 'custom' ? kind : amount, entryId);
    if (blocked) return 'unavailable';
    lock.current = true;
    setPending(kind === 'custom' ? kind : amount);
    const controller = polling.current;
    let tab: Window | null = null;
    let stage: 'prepare' | 'popup' | 'request' | 'response' | 'scope_changed' | 'open' | 'dispatched' = 'prepare';
    let requestSent = false;
    try {
      const host = getHost();
      const native = host.available(external);
      if (!native) {
        // Reserve the tab while the click still has transient user activation.
        stage = 'popup';
        tab = window.open('about:blank', '_blank');
        if (!tab) throw new Error('Top-up tab blocked');
        tab.opener = null;
        const meta = tab.document.createElement('meta');
        meta.name = 'referrer';
        meta.content = 'no-referrer';
        tab.document.head.append(meta);
      }
      stage = 'request';
      requestSent = true;
      const res = await apiFetch('/billing/recharge', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OpenTV-Account-Scope': scope },
        body: JSON.stringify({ workspaceId: wallet.workspaceId, amountUsd: amount }),
      });
      if (controller !== polling.current) {
        stage = 'scope_changed';
        return;
      }
      if (!res.ok) {
        const problem = accountIssue(res.status);
        if (problem === 'workspaceChanged') {
          const payload: unknown = await res.json().catch(() => {
            // fail-open: An unrecognized conflict keeps the generic request failure classification.
            return null;
          });
          if (controller !== polling.current) {
            stage = 'scope_changed';
            return;
          }
          if (payload && typeof payload === 'object' && 'error' in payload && payload.error === 'workspace_changed') {
            stage = 'scope_changed';
            setResult({ scope, issue: problem });
            // Close the reserved tab now. A successful wallet refresh must not silently
            // discard the interrupted selection or automatically restart checkout.
            tab?.close();
            tab = null;
            await controller?.refresh();
            if (controller === polling.current) return 'workspaceRetry';
            return;
          }
        }
        if (problem) {
          setResult({ scope, issue: problem });
          return;
        }
        if (res.status === 400) return 'selectionInvalid';
        if (res.status === 429) return 'rateLimited';
        return 'unavailable';
      }
      stage = 'response';
      const { intentId, loginBaseUrl } = await res.json();
      if (!controller || controller !== polling.current) {
        stage = 'scope_changed';
        return;
      }
      if (typeof intentId !== 'string' || !intentId.trim()) throw Error();
      const url = rechargeIntentUrl(intentId, typeof loginBaseUrl === 'string' ? loginBaseUrl : undefined);
      stage = 'open';
      if (native) {
        const opened = await host.invoke<{ ok: boolean }>(external, 'openExternal', { url });
        if (!opened.ok || !opened.data.ok) throw Error();
      } else {
        if (!tab || tab.closed || tab.location.href !== 'about:blank') throw new Error('Top-up tab unavailable');
        tab.location.replace(url);
        tab = null;
      }
      stage = 'dispatched';
      controller.markCheckout();
    } catch {
      if (controller !== polling.current) {
        stage = 'scope_changed';
        return;
      }
      if (stage === 'popup') return 'popupBlocked';
      if (stage === 'request') return 'network';
      if (stage === 'open') return 'failed';
      return 'unavailable';
    } finally {
      tab?.close();
      lock.current = false;
      setPending(undefined);
      // Dispatch only. The client cannot observe AMR page load or payment completion.
      trackEvent('external_navigation_result', {
        page: 'pricing', target: 'amr_recharge', entry_id: entryId, request_sent: requestSent,
        result: stage === 'dispatched' ? 'dispatched' : stage === 'scope_changed' ? 'aborted' : 'failed',
        stage,
      });
    }
  }
  return {
    wallet, workspaceId, busy: pending !== undefined || !enabled || loggingIn, pending, checkout, signIn, locale, t, signedIn, stale, issue,
    refreshing, refresh: () => polling.current?.refresh(),
  };
}

const Billing = createContext<ReturnType<typeof useWallet> | null>(null);
function StandaloneBilling({ children }: { children: ReactNode }) {
  return <Billing.Provider value={useWallet()}>{children}</Billing.Provider>;
}

export function BillingProvider({ children }: { children: ReactNode }) {
  return mounted ? children : <StandaloneBilling>{children}</StandaloneBilling>;
}

export function useDisplayedWallet() {
  return useContext(Billing)?.wallet;
}
export function useBilling() {
  const billing = useContext(Billing);
  if (!billing) throw Error('Missing BillingProvider');
  return billing;
}
