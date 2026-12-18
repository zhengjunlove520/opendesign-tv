# 千问渠道配音

在设置中添加 OpenAI 兼容供应商，使用千问渠道的 Base URL 和 API Key，保存并同步模型。已有的 `https://maas.qianwenaiapi.com/compatible-mode/v1` 可保持不变。

在配音节点中选择该渠道的 `qwen3-tts-flash`，再选择音色。默认使用 Cherry，可选 Serena、Ethan 和 Chelsie。节点中的台词会发送给该渠道，实际权限和费用由渠道账号决定。

项目会将这个模型的请求转换为原生 `/api/v1/services/aigc/multimodal-generation/generation` 格式，并将返回的音频下载到项目资产。API Key 只发给配置的渠道，不会随音频下载转发。

`asr` 模型用于识别语音，`realtime` 模型需要实时会话协议。它们仍会显示在同步列表中，配音节点暂不可选择。当前适配只启用 `qwen3-tts-flash`，MiniMax、CosyVoice 和其他千问语音模型需要各自的适配。

修改代码后重启项目，在设置中同步模型，再打开配音节点选择模型。不要将本模型切换到背景音乐或音效模式。

接口和音色参考 [Qwen-TTS HTTP API](https://www.alibabacloud.com/help/en/model-studio/qwen-tts-api) 与 [千问语音合成说明](https://platform.qianwenai.com/docs/developer-guides/speech/tts)。
