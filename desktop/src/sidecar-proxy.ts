import type { ChildProcess } from 'node:child_process';
import http from 'node:http';
import { readableExtraCa } from './extra-ca.ts';
import { endpoints } from '../../shared/api-environment.ts';
import { mergeProxyAwareEnv, proxyUrl, resolveSystemProxyEnv } from './proxy-env.ts';

export type ResolveProxy = (url: string) => Promise<string>;

// A PAC decision is a snapshot for the active API environment. Never
// download or evaluate scripts here. Electron returns an ordered fallback list.
async function resolveRoute(url: string, resolveProxy: ResolveProxy, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      resolveProxy(url),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), timeoutMs); }),
    ]);
    if (!result) return undefined;
    for (const entry of result.split(';').map(part => part.trim())) {
      if (/^DIRECT$/i.test(entry)) return null;
      const match = entry.match(/^(PROXY|HTTP|HTTPS)\s+(\S+)$/i);
      if (match) {
        const proxy = proxyUrl(match[2], match[1].toUpperCase() === 'HTTPS' ? 'https' : 'http');
        if (proxy) return proxy;
      }
    }
    return undefined;
  } catch {
    // fail-open: a failed lookup must preserve the previous or static route.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function matchesSystemBypass(list: string | undefined, host: string, port: number) {
  return list?.toLowerCase().split(/[,;\s]+/).some(token => {
    const suffix = ':' + port;
    const rule = (token.endsWith(suffix) ? token.slice(0, -suffix.length) : token).replace(/^\*\./, '.');
    return rule === '*' || rule === host || (rule.startsWith('.') && host.endsWith(rule));
  });
}

type Route = { api: number; direct: boolean; provider: number; proxy?: string | null };
type Routes = {
  http?: Route;
  https?: Route;
  system?: { id: number; env: NodeJS.ProcessEnv };
};

async function proxyEnvironment(
  env: NodeJS.ProcessEnv,
  resolveProxy?: ResolveProxy,
  readSystem = resolveSystemProxyEnv,
  timeoutMs = 2000,
  previous?: Routes,
  generation = 1,
) {
  let system: NodeJS.ProcessEnv = {};
  if (env.OPENTV_NO_SYSTEM_PROXY !== '1') {
    // Each protocol gets one startup retry. Only repeat the unanswered
    // question, preserving a working route even if the other protocol stalls.
    const routes = async (protocol: 'http' | 'https') => {
      let deadline = Date.now() + timeoutMs;
      let retry = !!previous && generation === 1;
      async function query(url: string) {
        if (!resolveProxy) return;
        const remaining = deadline - Date.now();
        const answer = remaining > 0 ? await resolveRoute(url, resolveProxy, remaining) : undefined;
        if (answer !== undefined || !retry) return answer;
        retry = false;
        deadline = Date.now() + timeoutMs;
        return resolveRoute(url, resolveProxy, timeoutMs);
      }
      const route = await query(endpoints.api.replace(/^https:/, protocol + ':'));
      const sample = route === null ? await query(protocol + '://api.openai.com') : undefined;
      return { route, sample };
    };
    const [settings, plain, secure] = await Promise.all([readSystem(), routes('http'), routes('https')]);
    // Both OS parsers supply NO_PROXY (even an empty list). An empty
    // object means discovery failed, not that the user removed exceptions.
    if (previous && Object.keys(settings).length && generation > (previous.system?.id ?? 0)) {
      previous.system = { id: generation, env: settings };
    }
    const fixed = previous?.system?.env ?? settings;
    const host = new URL(endpoints.api).hostname;
    // Cache a complete decision for each protocol before publishing either.
    // A focus refresh can finish one protocol while startup still awaits both.
    function accept(protocol: 'http' | 'https', { route, sample }: typeof plain,
      explicit: string | undefined, port: number) {
      const last = previous?.[protocol];
      if (generation > 1 && route === undefined) return last;
      const direct = route === null && !explicit;
      // Keep the API and provider generations independent. A focus event
      // can confirm DIRECT while an earlier provider lookup is still live.
      const keepApi = last && last.api > generation;
      const provider = generation > 1 && direct && sample === undefined ? 0 : generation;
      const keepProvider = last && last.provider > provider;
      // Only an OS exception explains two DIRECT results with a manual proxy.
      // Cache a fallback as null so the next OS read can change or remove
      // the manual proxy without replacing a successful PAC decision.
      const proxy = direct && sample !== undefined
        ? sample ?? (matchesSystemBypass(fixed.NO_PROXY, host, port) ? null : undefined)
        : route ?? null;
      const decision = {
        api: keepApi ? last.api : generation, direct: keepApi ? last.direct : direct,
        provider: keepProvider ? last.provider : provider, proxy: keepProvider ? last.proxy : proxy,
      };
      if (previous) previous[protocol] = decision;
      return decision;
    }
    const http = env.http_proxy || env.HTTP_PROXY;
    const https = env.https_proxy || env.HTTPS_PROXY || (fixed.HTTPS_PROXY ? undefined : http);
    const httpRoute = accept('http', plain, http, 80);
    const httpsRoute = accept('https', secure, https, 443);
    if (!httpRoute?.provider || !httpsRoute?.provider) return;
    system = {
      ...fixed,
      HTTP_PROXY: httpRoute.proxy === null ? fixed.HTTP_PROXY : httpRoute.proxy,
      HTTPS_PROXY: httpsRoute.proxy === null ? fixed.HTTPS_PROXY : httpsRoute.proxy,
    };
    // DIRECT describes the API, not the entire sidecar. Limit split bypass
    // to the right port, including Undici's HTTP_PROXY fallback for TLS.
    if (httpRoute.direct || httpsRoute.direct) {
      const bypass = httpRoute.direct && httpsRoute.direct ? host : host + (httpsRoute.direct ? ':443' : ':80');
      system.NO_PROXY = [fixed.NO_PROXY, bypass].join(',');
    }
  }
  return mergeProxyAwareEnv(process.platform, system, env);
}

export async function sidecarNetworkEnv(
  env: NodeJS.ProcessEnv,
  resolveProxy?: ResolveProxy,
  readSystem = resolveSystemProxyEnv,
  timeoutMs = 2000,
): Promise<NodeJS.ProcessEnv> {
  const extraCa = readableExtraCa(env);
  const merged = (await proxyEnvironment(env, resolveProxy, readSystem, timeoutMs))!;
  for (const key of Object.keys(merged)) {
    if (/^(NODE|OPENTV)_EXTRA_CA_CERTS$/i.test(key)) delete merged[key];
  }
  const file = await extraCa;
  if (file) {
    merged.NODE_EXTRA_CA_CERTS = file;
    // The hardened Electron helper strips the standard key before server JS.
    merged.OPENTV_EXTRA_CA_CERTS = file;
  }
  merged.NODE_USE_ENV_PROXY ??= '1';
  merged.NODE_USE_SYSTEM_CA = env.OPENTV_NO_SYSTEM_CA === '1' ? '0' : env.NODE_USE_SYSTEM_CA ?? '1';
  return merged;
}

export interface ProxyOptions {
  ready?: Promise<void>;
  readSystem?: typeof resolveSystemProxyEnv;
  timeoutMs?: number;
}

export function sendProxy(child: Pick<ChildProcess, 'send'>, { HTTP_PROXY, HTTPS_PROXY, NO_PROXY }: NodeJS.ProcessEnv) {
  const warn = () => console.warn('[opentv-sidecar] proxy IPC failed');
  try {
    child.send({ type: 'opentv:proxy', HTTP_PROXY, HTTPS_PROXY, NO_PROXY }, error => { if (error) warn(); });
  } catch {
    warn();
  }
}

// Share one OS read. Use a PAC answer that arrives during port/path/CA
// setup. Only legacy or external runtimes need the bounded startup snapshot.
export function prepareNetwork(env: NodeJS.ProcessEnv, resolveProxy?: ResolveProxy,
  { ready, readSystem = resolveSystemProxyEnv, timeoutMs = 2000 }: ProxyOptions = {}) {
  const live = !env.OPENTV_NODE_BINARY?.trim() &&
    'setGlobalProxyFromEnv' in http && typeof http.setGlobalProxyFromEnv === 'function';
  const enabled = live && env.OPENTV_NO_SYSTEM_PROXY !== '1' && resolveProxy;
  const fixed = enabled && readSystem();
  const read = fixed ? () => fixed : readSystem;
  let latest: NodeJS.ProcessEnv | undefined;
  const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'];
  let generation = 0;
  const previous: Routes = {};
  let publish: ((value: NodeJS.ProcessEnv) => void) | undefined;
  async function probe(initial: boolean) {
    if (!enabled) return;
    const current = ++generation;
    if (ready) await ready;
    const result = await proxyEnvironment(env, enabled, initial ? read : readSystem, timeoutMs, previous, current);
    // Re-send complete snapshots after transient delivery/installation errors.
    // The child compares them with the configuration it actually installed.
    const complete = [previous.http, previous.https].every(route => route?.provider === current);
    if (result && (complete || !latest || keys.some(key => result[key] !== latest?.[key]))) {
      latest = result;
      publish?.(result);
    }
  }
  void probe(true);
  return {
    live,
    startup: live ? sidecarNetworkEnv(env, undefined, read)
      : Promise.resolve(ready).then(() => sidecarNetworkEnv(env, resolveProxy, read, timeoutMs)),
    snapshot(base: NodeJS.ProcessEnv) {
      delete base.OPENTV_PROXY_PENDING;
      if (!latest) {
        if (enabled) base.OPENTV_PROXY_PENDING = '1';
        return base;
      }
      for (const key of keys) {
        if (latest[key] === undefined) delete base[key];
        else base[key] = latest[key];
      }
      return base;
    },
    connect(send: (value: NodeJS.ProcessEnv) => void) {
      publish = send;
      if (latest) send(latest);
    },
    refresh: () => probe(false),
  };
}
