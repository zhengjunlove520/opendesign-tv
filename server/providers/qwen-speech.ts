// Qwen3-TTS uses the native multimodal API, even with an OpenAI-compatible text URL.
export function qwenSpeech(baseUrl: string, id: string) {
  if (id !== 'qwen3-tts-flash') return;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['maas.qianwenaiapi.com', 'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com'].includes(url.hostname) ||
        !['/compatible-mode/v1', '/api/v1'].includes(url.pathname.replace(/\/+$/, ''))) return;
    return {
      endpoint: url.origin + '/api/v1/services/aigc/multimodal-generation/generation',
      voices: ['Cherry', 'Serena', 'Ethan', 'Chelsie'], defaultVoice: 'Cherry',
    };
  } catch { return; }
}
