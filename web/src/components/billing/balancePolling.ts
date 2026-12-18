const POLL_INTERVAL = 5 * 60_000;
const CHECKOUT_DELAYS = [5_000, 15_000, 30_000, 60_000];

interface BalancePollingOptions {
  refresh: (signal: AbortSignal) => Promise<number | undefined>;
  window: Pick<Window, 'setTimeout' | 'clearTimeout' | 'addEventListener' | 'removeEventListener'>;
  document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}

export function createBalancePolling({ refresh: readBalance, window, document }: BalancePollingOptions) {
  let disposed = false;
  let request: AbortController | undefined;
  let timer: number | undefined;
  let balance: number | undefined;
  let awaitingReturn = false;
  let checks: number[] = [];

  function pause() {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  async function poll() {
    if (disposed || document.visibilityState !== 'visible' || request) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    try {
      const next = await readBalance(controller.signal);
      if (!controller.signal.aborted && next !== undefined) {
        // Concurrent usage can debit the wallet while a top-up is settling.
        if (balance !== undefined && next > balance) checks = [];
        balance = next;
      }
    } catch {
      // fail-open: preserve the last known balance and continue polling after transient errors.
    } finally {
      if (request === controller) {
        request = undefined;
        // Keep deadlines relative to the first return, even after another focus or a slow response.
        const now = Date.now();
        checks = checks.filter((deadline) => deadline > now);
        timer = window.setTimeout(refresh, checks.length ? checks[0] - now : POLL_INTERVAL);
      }
    }
  }

  function refresh() {
    void poll();
  }

  function onReturn() {
    if (document.visibilityState !== 'visible') return;
    if (awaitingReturn) {
      awaitingReturn = false;
      const now = Date.now();
      checks = CHECKOUT_DELAYS.map((delay) => now + delay);
    }
    refresh();
  }

  function onVisibility() {
    if (document.visibilityState === 'visible') onReturn();
    else pause();
  }

  window.addEventListener('focus', onReturn);
  document.addEventListener('visibilitychange', onVisibility);
  refresh();

  return {
    markCheckout() {
      if (disposed) return;
      awaitingReturn = true;
      if (!checks.length) return;
      checks = [];
      if (!request && document.visibilityState === 'visible') {
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, POLL_INTERVAL);
      }
    },
    refresh: poll,
    dispose() {
      disposed = true;
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onVisibility);
      pause();
    },
  };
}
