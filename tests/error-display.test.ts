import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OpenDesignMediaError,
  createOpenDesignTaskFailureError,
} from '../server/providers/opendesign.ts';
import { classifyNodeError } from '../web/src/utils/monetization.ts';
import {
  extractRequiredCredits,
  formatUserError,
  isContentSafetyError,
} from '../web/src/utils/errorDisplay.ts';

describe('createOpenDesignTaskFailureError', () => {
  it('maps async poll insufficient_balance JSON error to OpenDesignMediaError 402', () => {
    const err = createOpenDesignTaskFailureError('image', 'failed', {
      code: 'insufficient_balance',
      message: 'Required credits: 395.',
      retryable: true,
    });
    assert.ok(err instanceof OpenDesignMediaError);
    assert.equal(err.status, 402);
    assert.equal(err.billing?.code, 'insufficient_balance');
    assert.equal(classifyNodeError(err), 'insufficient_balance');
    assert.equal(extractRequiredCredits(err.message), 395);
    assert.equal(
      formatUserError(err.message, 'zh-CN', { errorCode: 'insufficient_balance', context: 'node' }),
      'OpenDesign 积分不足（本次需 395 积分），本次未扣费',
    );
    assert.equal(
      formatUserError(err.message, 'en-US', { errorCode: 'insufficient_balance', context: 'node' }),
      'Not enough OpenDesign credits (395 required, not charged)',
    );
  });

  it('maps async poll tier_limit_exceeded, unauthorized, and rate_limited to structured HTTP statuses', () => {
    const tierErr = createOpenDesignTaskFailureError('video', 'failed', {
      code: 'tier_limit_exceeded',
      message: 'Plus plan required',
    });
    assert.ok(tierErr instanceof OpenDesignMediaError);
    assert.equal(tierErr.status, 403);
    assert.equal(tierErr.billing?.code, 'tier_limit_exceeded');

    const authErr = createOpenDesignTaskFailureError('audio', 'failed', {
      code: 'unauthorized',
      message: 'Token expired',
    });
    assert.ok(authErr instanceof OpenDesignMediaError);
    assert.equal(authErr.status, 401);
    assert.equal(authErr.authExpired, true);

    const rateErr = createOpenDesignTaskFailureError('image', 'failed', {
      code: 'rate_limited',
      message: 'Too many requests',
    });
    assert.ok(rateErr instanceof OpenDesignMediaError);
    assert.equal(rateErr.status, 429);
    assert.equal(rateErr.billing, undefined);
  });
});

describe('formatUserError', () => {
  it('falls back to English billing errors for Japanese and Korean', () => {
    for (const locale of ['ja-JP', 'ko-KR'] as const) {
      assert.equal(
        formatUserError('Insufficient balance', locale, { errorCode: 'insufficient_balance' }),
        formatUserError('Insufficient balance', 'en-US', { errorCode: 'insufficient_balance' }),
      );
    }
  });

  it('sanitizes raw OpenDesign poll JSON errors even without errorCode', () => {
    const raw =
      'OpenDesign task failed: {"code":"insufficient_balance","message":"Required credits: 395.","retryable":true}';
    const zh = formatUserError(raw, 'zh-CN', { context: 'node' });
    assert.equal(zh, 'OpenDesign 积分不足（本次需 395 积分），本次未扣费');
    assert.ok(!zh.includes('{'));
    assert.ok(!zh.includes('insufficient_balance'));
  });

  it('formats Tier 1 billing, auth, rate limit, and 503 messages without technical leakage', () => {
    assert.equal(
      formatUserError('OpenDesign image submit HTTP 403: tier_limit_exceeded', 'zh-CN'),
      '当前套餐不含该多模态权益（Go Plus 起解锁图/视/音）',
    );
    assert.equal(
      formatUserError('OpenDesign account is not signed in', 'zh-CN'),
      '尚未登录 OpenDesign，请先点击登录',
    );
    assert.equal(
      formatUserError('OpenDesign image submit HTTP 401: session expired', 'zh-CN'),
      'OpenDesign 登录已过期，当前画布与提示词已保留',
    );
    assert.equal(
      formatUserError('OpenDesign image submit HTTP 429: too many requests', 'zh-CN'),
      '当前生成请求较多，请稍候几秒再试（未扣费）',
    );
    assert.equal(
      formatUserError('OpenDesign video submit HTTP 503: Service Unavailable', 'zh-CN'),
      '云端模型服务暂时繁忙，请稍后重试（未扣费）',
    );
  });

  it('formats Tier 2 workflow and generation errors cleanly', () => {
    assert.equal(
      formatUserError('Director LLM output did not contain valid JSON', 'zh-CN'),
      '分镜或角色脚本格式解析失败，请点击重试或切换文本模型',
    );
    assert.equal(
      formatUserError('OpenDesign media generation timed out', 'zh-CN'),
      '生成超时，请点击重试（未生成结果不会扣费）',
    );
    assert.equal(
      formatUserError('OpenDesign did not return task_id', 'zh-CN'),
      '模型本次未返回有效素材，请调整提示词或稍后重试',
    );
    assert.equal(
      formatUserError('OpenDesign elevenlabs: parameters.text exceeds 1200 characters.', 'zh-CN'),
      '配音文案超过模型上限（最多 1200 字），请精简后重试',
    );
    assert.equal(
      formatUserError('Node shot-1 is already running as job job_123', 'zh-CN'),
      '当前已有任务在运行，请等待完成或先停止后再试',
    );
    assert.equal(
      formatUserError('Workflow graph contains a cycle', 'zh-CN'),
      '画布节点连线存在循环依赖，请检查并断开闭环后再运行',
    );
  });

  it('distinguishes a ComfyUI workflow rejection from a connection failure', () => {
    const prefix = 'Local ComfyUI/FreeVideo /prompt failed (HTTP 400): ';
    const missing = prefix + JSON.stringify({
      error: {
        type: 'missing_node_type', message: "Node 'MiniMaxH3ImageGenerate' not found.",
        extra_info: { class_type: 'MiniMaxH3ImageGenerate' },
      },
    });
    assert.equal(formatUserError(missing, 'zh-CN', { context: 'node' }),
      'ComfyUI 缺少 MiniMaxH3ImageGenerate 节点，请切换图片模型或安装对应节点');
    assert.match(formatUserError(missing, 'en-US'), /missing.*MiniMaxH3ImageGenerate/i);
    assert.equal(formatUserError('模型当前不可用（ComfyUI 缺少 MiniMaxH3ImageGenerate 节点）', 'zh-CN'),
      formatUserError(missing, 'zh-CN'));
    const other = prefix + '{"error":{"type":"missing_node_type","extra_info":{"class_type":"Unknown /private/path"}}}';
    assert.equal(formatUserError(other, 'zh-CN'), 'ComfyUI 缺少工作流所需的节点，请检查节点安装或切换模型');
    const invalid = prefix + '{"error":{"type":"prompt_outputs_failed_validation","details":"private"}}';
    assert.equal(formatUserError(invalid, 'zh-CN'), 'ComfyUI 工作流校验失败，请检查模型文件和节点参数');
    assert.match(formatUserError(invalid, 'en-US'), /workflow validation/i);
  });

  it('formats Tier 3 connector, BYOK, local tool, and external agent errors', () => {
    assert.equal(
      formatUserError('vela-cli binary not found (ENOENT)', 'zh-CN'),
      '未检测到本地登录组件，请先重新安装或使用 API Key 接入',
    );
    assert.equal(
      formatUserError('AtlasCloud HTTP 401: invalid api key', 'zh-CN'),
      'AtlasCloud API Key 无效或无权限，请在「设置 → 模型服务」核对',
    );
    assert.equal(
      formatUserError('WaveSpeed HTTP 402: insufficient balance', 'zh-CN'),
      'WaveSpeed 账户余额不足，请前往对应平台充值或切换其他模型',
    );
    assert.equal(
      formatUserError('ffmpeg binary not found', 'zh-CN'),
      '未检测到本地 FFmpeg，请先安装 FFmpeg 后再导出',
    );
    assert.equal(
      formatUserError('ComfyUI request failed: connect ECONNREFUSED 127.0.0.1:8188', 'zh-CN'),
      '无法连接本地模型服务，请确认服务已启动后重试',
    );
    assert.equal(
      formatUserError('Codex exited with code 1', 'zh-CN'),
      '本地 Agent 会话意外中断，请检查工具登录状态后重试',
    );
    assert.equal(
      formatUserError('Compatible chat failed (HTTP 402): {"error":{"message":"Insufficient Balance"}}', 'zh-CN'),
      'API 账户余额不足，请前往对应平台充值或切换其他模型',
    );
    assert.match(
      formatUserError('Compatible chat failed (HTTP 401): Unauthorized', 'zh-CN'),
      /API Key 无效或无权限/,
    );
    assert.equal(
      formatUserError('OpenDesign Link HTTP 403: Request failed. Please retry.', 'zh-CN'),
      '当前账号暂无权限执行此操作，请刷新账号状态或稍后重试',
    );
    assert.equal(
      formatUserError('Error: boom\n    at /home/alice/app/server.ts:12:3', 'zh-CN'),
      '操作未能完成，请稍后重试',
    );
    assert.equal(
      formatUserError('Error: boom\n    at async run (/app/x.ts:1:1)', 'zh-CN'),
      '操作未能完成，请稍后重试',
    );
  });

  it('formats Tier 4 archives and blocks unknown raw JSON/HTTP leakage while keeping clean Chinese messages', () => {
    for (const brand of ['OpenDesign TV', 'OpenTV']) {
      assert.equal(
        formatUserError('Invalid ' + brand + ' archive: missing project.json', 'zh-CN'),
        '项目压缩包格式无效或超出大小限制，请重新导出后再导入',
      );
    }
    const sanitized = formatUserError('OpenDesign task failed: {"code":"internal_oops","trace":"xyz"}', 'zh-CN', {
      context: 'node',
    });
    assert.equal(sanitized, '生成失败，请稍后重试');
    assert.ok(!sanitized.includes('{'));

    const cleanZh = 'Kling 4.5 最多支持 2 张输入图片，请移除多余图片、关闭角色一致性参考或切换模型。';
    assert.equal(formatUserError(cleanZh, 'zh-CN', { context: 'node' }), cleanZh);
  });

  it('formats provider setup, connection tests, local 503, fal queue, archive, canvas, and WebGL errors', () => {
    assert.equal(
      formatUserError('fal API key is required.', 'zh-CN'),
      '请先填写 fal.ai API Key 并保存配置',
    );
    assert.equal(
      formatUserError('WaveSpeed API key is required.', 'zh-CN'),
      '请先填写 WaveSpeed API Key 并保存配置',
    );
    assert.equal(
      formatUserError('AtlasCloud API key is not configured.', 'zh-CN'),
      '请先填写 AtlasCloud API Key 并保存配置',
    );
    assert.equal(
      formatUserError('Base URL is required.', 'zh-CN'),
      '请先填写 Base URL 并保存配置',
    );
    assert.equal(
      formatUserError('WaveSpeedAI returned 0 models or rejected API key.', 'zh-CN'),
      'WaveSpeed 连接失败：API Key 无效或暂未获取到可用模型',
    );
    assert.equal(
      formatUserError('Vela CLI connector is not installed.', 'zh-CN'),
      '未检测到本地登录组件，请先重新安装或使用 API Key 接入',
    );
    assert.equal(
      formatUserError('SGLang endpoint returned HTTP 503 (http://127.0.0.1:30000/v1/models)', 'zh-CN'),
      '无法连接本地模型服务，请确认服务已启动后重试',
    );
    assert.equal(
      formatUserError('fal did not return queue status/response URLs', 'zh-CN'),
      'fal.ai 请求失败，请稍后重试或检查模型参数',
    );
    assert.equal(
      formatUserError('Endpoint returned HTTP 401', 'zh-CN'),
      '接口鉴权失败，请检查 API Key 或 Base URL 是否正确',
    );
    assert.equal(
      formatUserError('Export failed (500)', 'zh-CN'),
      '导出失败，请稍后重试',
    );
    assert.equal(
      formatUserError('Archive too large', 'zh-CN'),
      '项目压缩包格式无效或超出大小限制，请重新导出后再导入',
    );
    assert.equal(
      formatUserError('Cannot delete the only remaining canvas in a project', 'zh-CN'),
      '项目至少需要保留一个画布，无法删除最后一个画布',
    );
    assert.equal(
      formatUserError('WebGL is not available in this browser.', 'zh-CN'),
      '当前浏览器暂不支持 WebGL，无法渲染 3D 预览',
    );
    assert.equal(
      formatUserError('OpenDesign account changed. Check the account before running again.', 'zh-CN'),
      '登录状态已变更，请刷新账号状态后重试',
    );
    assert.equal(
      formatUserError(
        'OpenDesign video submit HTTP 400: {"error":"invalid_request","message":"[code=invalid_request] The request is invalid. Please check the request parameters."}',
        'zh-CN',
        { context: 'node' },
      ),
      '生成模式或参数与当前模型不兼容，请检查所选模式、输入素材或切换模型后重试',
    );
  });
});

describe('OPEND-7565: content moderation rejections show a clear message', () => {
  const body = JSON.stringify({ error: { code: 'content_policy_violation', message: 'InputImageSensitiveContentDetected.PrivacyInformation' } });
  const messages = [
    new OpenDesignMediaError('video', 400, body).message,
    new OpenDesignMediaError('video', 403, body).message,
    createOpenDesignTaskFailureError('video', 'failed', { code: 'content_policy_violation', message: 'rejected' }, ' (task_id=vwt_x)').message,
    createOpenDesignTaskFailureError('video', 'failed', { code: 'input_policy', message: 'The input image may contain real person.' }).message,
    createOpenDesignTaskFailureError('video', 'failed', { code: 'InputImageSensitiveContentDetected.PrivacyInformation' }).message,
  ];
  for (const [index, message] of messages.entries()) {
    it(`maps rejection ${index + 1} to the content safety message`, () => {
      assert.equal(formatUserError(message, 'zh-CN', { context: 'node' }), '内容未通过审核，请修改提示词或更换参考图。');
      assert.equal(formatUserError(message, 'en-US', { context: 'node' }),
        'Content review failed. Edit the prompt or replace the reference image.');
    });
  }
});

describe('OPEND-7565: one content safety check for canvas, adaptation and server', () => {
  it('recognizes moderation and input-image privacy codes, and nothing else', () => {
    for (const text of ['content_policy_violation', 'input_policy', 'InputImageSensitiveContentDetected.PrivacyInformation', 'moderation_blocked']) {
      assert.equal(isContentSafetyError(text), true, text);
    }
    for (const text of ['tier_limit_exceeded', 'server_busy', 'fetch failed', 'needs_reconciliation', 'request_state_unknown']) {
      assert.equal(isContentSafetyError(text), false, text);
    }
  });
  it('treats a 403 input-image rejection as moderation, not a plan limit', () => {
    for (const code of ['input_policy', 'InputImageSensitiveContentDetected.PrivacyInformation']) {
      const err = new OpenDesignMediaError('video', 403, JSON.stringify({ error: { code } }));
      assert.equal(err.billing, undefined, code);
      assert.equal(err.limitCode, undefined, code);
      assert.equal(err.message, '内容未通过审核，请调整后再试。', code);
    }
  });
});
