# 在 OpenDesign TV 使用 AutoDL MiniMax H3

本分支接入 [H3 多图多音频生视频工作流](https://www.autodl.art/large-model/comfyui/minimax_h3_zm_u24)。AutoDL 云端生成会计费，价格以工作流页面为准。应用内的美元估算不包含这笔费用。请在 AutoDL 控制台核对用量。

## 启用和使用

1. 在设置的模型供应商列表选择 **AutoDL**。从 [AutoDL 令牌管理](https://autodl.art/large-model/tokens) 获取 ComfyUI 分组的令牌，填入 API Key，保存并启用。令牌原样填写，无需添加 Bearer。也可以在首次启动前设置环境变量 `AUTODL_API_KEY`。
2. 原先用 `autodl` 作为 ID、类型为本地视频、地址为此工作流完整官方提交地址的配置，读取时会自动识别。应用保留原地址和凭据，支持 `autodl.art` 与 `www.autodl.art`。其他本地 H3 配置保持原样。连接测试只校验本地配置，不验证远端权限或余额。
3. 新建视频节点，选择 **MiniMax H3 · AutoDL** 和「全能参考」。点击「上传」、用 @ 选择项目资产，或连接上游图片和音频节点。填写提示词。如果已有公网 HTTPS 素材链接，也可以展开「AutoDL · 补充链接（可选）」逐行粘贴。支持 1–9 张图片和 0–3 段音频。链接会随画布保存，请避免在其中嵌入长期密钥。
4. 选择 1–15 秒、480p 或 768p，画幅可选竖屏 9:16、横屏 16:9 或方形 1:1。确认后运行。批量生成的每个版本都会独立提交。

## 用 AI 导演拆分长镜头

在 AI 导演里写明目标总时长，开启「自动搭建分镜工作流」，勾选「新视频节点使用 AutoDL H3」，再点「拆解分镜工作流」。勾选后生成的新视频节点会用全能参考模式，接入各镜的画面，时长跟随对应分镜。已有分支保留。拆解会调用所选文本模型，生成视频时才会向 AutoDL 提交任务。

导演和剧本会按剧情增加镜数，每镜最多 15 秒。若模型仍返回超长分镜，应用优先按动作时间码切分。例如 18 秒的镜头在第 9 秒切开后，后半段的 9–13 秒和 13–18 秒会改成 0–4 秒和 4–9 秒。缺少时间码时按时长和句子拆分，生成前请核对动作和台词衔接。

在已有节点手动切换到 AutoDL H3 时，应用会按识别到的有效时间码设置时长。手动粘贴提示词时，请确保时间轴在节点时长以内。超过 15 秒的时间轴会在上传前提示拆分。

## 使用上游节点和本地素材

默认无需配置上传服务。运行时，后端读取项目素材，将 JPG、PNG、WebP 图片和 MP3、WAV、FLAC 音频编码成 Base64 数据 URL，随生成请求直接发送至 AutoDL。本地素材合计上限为 50 MB，按编码前的文件大小计算。画布保存项目资产引用，不保存编码后的请求。图片引用按本次请求的实际顺序转换成 `<Picture 1>` 等标记。

如需改用自己的素材托管服务，可在项目根目录的 `.env.local` 中填写以下选项并重启后端。配置后本地文件将先上传到该服务，再把返回的链接传给 AutoDL。

```dotenv
AUTODL_MEDIA_UPLOAD_URL=https://uploads.example.org/media
AUTODL_MEDIA_UPLOAD_TOKEN=
AUTODL_MEDIA_UPLOAD_PRESET=
```

示例域名需要替换。上传服务须接受 multipart POST 请求，文件字段为 `file`，成功返回 JSON 字段 `url` 或 `secure_url`。选填的 `AUTODL_MEDIA_UPLOAD_TOKEN` 以 Bearer 方式发送给上传服务，`AUTODL_MEDIA_UPLOAD_PRESET` 对应表单字段 `upload_preset`。上传服务令牌与 AutoDL 令牌分开管理。保留期限和删除策略由上传服务决定，请预留排队及生成时间。

本地素材使用 `ref_image` 和 `audio` 端口连接。每类素材先使用画布收集的素材，再依次追加手填链接，合计不能超过上限。链接输入框仅用于 HTTPS 地址。本地素材请通过上传、资产库或画布连线添加。

## MCP 调用

使用 `opentv_list_models`，设置 `providerId` 为 `autodl`、`modality` 为 `video`。检查模型的 `available` 与 `inputContract`，创建视频节点并在 `data` 内填写参数。下面是使用公网链接的节点数据示例，请将示例链接替换成真实链接。

```json
{
  "model": "autodl:minimax_h3_zm_u24",
  "providerId": "autodl",
  "mode": "reference-to-video",
  "prompt": "镜头缓慢拉远，风吹动树梢，保持人物外观一致",
  "durationSec": 5,
  "aspectRatio": "9:16",
  "resolution": "768p",
  "autoDLImageUrls": "https://assets.example.org/character.png\nhttps://assets.example.org/scene.jpg",
  "autoDLAudioUrls": "https://assets.example.org/dialogue.mp3"
}
```

## 任务和故障排查

按 [AutoDL ComfyUI API](https://autodl.art/docs/comfyui_api/) 提交一次工作流并用任务 ID 查询，完成后立即下载 MP4 至项目。遇到超时或断网，请先查云端任务记录。停止本地等待不会取消已提交的云端任务，重新运行可能再次计费。401 或 403 时检查令牌分组、有效期及工作流访问权限。

更改源码后运行 `node --experimental-strip-types --test tests/autodl.test.ts`。测试使用临时项目和模拟接口，不上传实际素材，也不消费 AutoDL 额度。
