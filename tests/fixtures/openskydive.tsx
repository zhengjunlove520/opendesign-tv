import { mountApi } from '@/api/transport';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { bindHost, createStandaloneHost } from '@/host';
import { localPreferences } from '@/store/preferences';
import { initializeStore, useAppStore } from '@/store/useAppStore';
import { VoiceEntry } from '@/components/voice/VoiceEntry';
import { OpenSkydiveSettingsSection } from '@/components/settings/OpenSkydiveSettingsSection';
import { readOpenSkydivePrefs, writeOpenSkydivePrefs } from '@/components/voice/openSkydivePrefs';

// Origin-scoped storage, so retry markers survive a reload on the same port.
initializeStore(localPreferences());
const stops: string[][] = [];
useAppStore.setState({
  locale: 'en-US',
  openSettings: section => { document.body.dataset.settings = section; },
  activeProjectId: 'project',
  activeSessionId: { project: 'session' },
  stopAgentSession: async (project, session) => { stops.push([project, session]); },
});
writeOpenSkydivePrefs({ sttEngine: 'browser' });
Object.assign(window, { SpeechRecognition: class { start() {} stop() {} } });
navigator.mediaDevices.getUserMedia = async () => { throw new Error('No microphone in this fixture'); };

const statusRequests: (AbortSignal | null | undefined)[] = [];
// The profile config.json outlives the page; tests seed it before each launch.
const { __profile: seeded = {}, __settingsDown: settingsDown = false, __settingsDelay: settingsDelay = 0, __patch: patchMode = 'ok' } =
  window as unknown as {
    __profile?: Record<string, unknown>; __settingsDown?: boolean; __settingsDelay?: number;
    // 'down' fails the PATCH; 'ignored' answers 200 without storing it, like an unreadable config.
    __patch?: 'ok' | 'down' | 'ignored';
  };
let profile = seeded;
const settingsPatches: { patch: Record<string, unknown>; migrated: boolean }[] = [];
window.fetch = async (input, init) => {
  if (String(input).startsWith('/api/voice-companion/status')) {
    statusRequests.push(init?.signal);
    return Response.json({ visionModels: [], defaultVisionModel: 'fixture-model' });
  }
  if (String(input).endsWith('/api/settings')) {
    if (settingsDown) return Response.json({ error: 'unavailable' }, { status: 500 });
    if (init?.method !== 'PATCH') await new Promise(resolve => setTimeout(resolve, settingsDelay));
    if (init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body));
      const migrated = new Headers(init.headers).get('X-OpenTV-Settings-Source') === 'migrated';
      settingsPatches.push({ patch, migrated });
      if (patchMode === 'down') return Response.json({ error: 'unavailable' }, { status: 500 });
      if (patchMode === 'ok' && (!migrated || !('openSkydivePosition' in profile))) profile = { ...profile, ...patch };
    }
    return Response.json({ settings: profile });
  }
  return Response.json({});
};
const root = createRoot(document.querySelector('main')!);
function render(settings = false) {
  flushSync(() => root.render(
    <MemoryRouter>
      <VoiceEntry />
      {settings && <OpenSkydiveSettingsSection />}
    </MemoryRouter>,
  ));
}
function setPlatform(platform: string) {
  bindHost(createStandaloneHost({ navigator: { platform, userAgent: 'Fixture' } }));
}
render();
Object.assign(window, { stops, statusRequests, render, setPlatform, readOpenSkydivePrefs, writeOpenSkydivePrefs, settingsPatches });

function hostVoice() {
  mountApi({ manifest: { name: 'opentv' }, sdk: {
    fetch: async (input: string) => {
      document.body.dataset.route = input;
      return Response.json({ whisperReady: true });
    },
    session: { on: () => () => {} },
  } as unknown as Parameters<typeof mountApi>[0]['sdk'] });
}
Object.assign(window, { hostVoice, unmountVoice: () => root.unmount() });
