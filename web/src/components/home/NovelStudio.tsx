import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from 'open-design-ui/button';
import { indexNovel, novelSourceLabel, NOVEL_TAG, NOVEL_LIMIT, type NovelSummary, type NovelModel } from '@shared/novel';
import type { AspectRatio, ModelDescriptor } from '@shared/types';
import { api } from '../../api/client';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore } from '../../store/useAppStore';
import './novel-studio.css';

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function mediaOptions(models: ModelDescriptor[], type: 'image' | 'audio') {
  return models.filter(m => m.modality === type && m.available !== false &&
    (type === 'image' ? m.categories.includes('TEXT-TO-IMAGE') || m.supportedModes?.includes('text-to-image')
      : m.categories.includes('TEXT-TO-SPEECH') || m.supportedModes?.includes('text-to-speech')));
}

function modelKey(m: NovelModel) { return JSON.stringify(m); }

export function NovelStudio({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const zh = useAppStore(s => s.locale === 'zh-CN');
  const tr = (cn: string, en: string) => zh ? cn : en;
  const refresh = useAppStore(s => s.refreshProjects);
  const models = useAppStore(s => s.models);
  const providers = useAppStore(s => s.providers);
  const project = useAppStore(s => s.projects.find(p => p.id === projectId));
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const paused = useRef(false);
  const [id, setId] = useState(projectId);
  const [title, setTitle] = useState(project?.name ?? '');
  const [text, setText] = useState('');
  const [direction, setDirection] = useState('');
  const [seconds, setSeconds] = useState(60);
  const [ratio, setRatio] = useState<AspectRatio>(project?.aspectRatio ?? '9:16');
  const [h3, setH3] = useState(false);
  const [image, setImage] = useState('');
  const [audio, setAudio] = useState('');
  const [book, setBook] = useState<NovelSummary>();
  const [outline, setOutline] = useState('');
  const [busy, setBusy] = useState(!!projectId);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState(false);
  const [all, setAll] = useState(false);
  const next = book?.episodes.findIndex(e => !e.canvasId) ?? -1;
  const planning = !!book && book.nextSection < book.sections.length;
  const ready = providers.some(p => p.kind === 'autodl' && p.enabled && p.hasApiKey);
  const done = book?.episodes.filter(e => e.canvasId).length ?? 0;

  function display(value: NovelSummary) {
    setBook(value);
    setOutline(value.episodes.find(e => !e.canvasId)?.outline ?? '');
  }

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let disposed = false;
    if (projectId) {
      void api.novelProgress(projectId).then(({ book }) => {
        if (!disposed && book) display(book);
      }).catch(err => { if (!disposed) setError(errorText(err)); })
        .finally(() => { if (!disposed) setBusy(false); });
    }
    return () => { disposed = true; paused.current = true; el.close(); };
  }, [projectId]);

  async function readFile(file: File) {
    setError('');
    try {
      if (file.size > 4 * NOVEL_LIMIT) throw new Error(tr('文件过大，请分卷导入。', 'Please split this book into smaller volumes.'));
      const bytes = await file.arrayBuffer();
      let decoded: string;
      try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { decoded = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      setText(decoded);
      if (!title && !id) setTitle(file.name.replace(/\.(txt|md)$/i, '').slice(0, 100));
    } catch (err) { setError(errorText(err)); }
  }

  async function run(until: 'plan' | 'one' | 'all') {
    if (busy) return;
    setBusy(true);
    setError('');
    setStopping(false);
    paused.current = false;
    let pid = id;
    let current = book;
    try {
      if (!current) {
        indexNovel(text);
        if (!pid) {
          const created = await api.createProject({ name: title.trim() || tr('未命名小说', 'Untitled novel'),
            kind: 'short-drama', aspectRatio: ratio, tags: [NOVEL_TAG] });
          pid = created.project.id;
          setId(pid);
          setTitle(created.project.name);
        }
        setMessage(tr('正在保存原文和章节索引', 'Indexing chapters'));
        current = await api.novelStep(pid, { action: 'import', text, options: {
          direction, seconds, h3, image: image ? JSON.parse(image) : undefined, audio: audio ? JSON.parse(audio) : undefined,
        } });
        display(current);
        setText('');
      }
      while (current.nextSection < current.sections.length && !paused.current) {
        setMessage(tr('正在分析原著 · ', 'Analyzing · ') + current.sections[current.nextSection].title);
        current = await api.novelStep(pid, { action: 'plan', revision: current.revision });
        display(current);
      }
      let edit = planning || !book ? undefined : outline.trim();
      while (until !== 'plan' && !paused.current) {
        const index = current.episodes.findIndex(e => !e.canvasId);
        if (index < 0) break;
        setMessage(tr('正在编写第 ' + (index + 1) + ' 集剧本与分镜', 'Writing episode ' + (index + 1)));
        current = await api.novelStep(pid, { action: 'write', revision: current.revision, outline: edit });
        edit = undefined;
        display(current);
        if (until === 'one') break;
      }
    } catch (err) { setError(errorText(err)); }
    finally {
      setBusy(false);
      setMessage('');
      setStopping(false);
      if (pid) void refresh();
    }
  }

  async function download() {
    if (!book) return;
    setError('');
    try {
      const parts = ['# ' + title, book.world, ...book.entities.map(e => '## ' + e.name + '\n' + e.description + '\n' + e.visualPrompt)];
      for (const [i, ep] of book.episodes.entries()) {
        parts.push('## 第' + (i + 1) + '集 ' + ep.title, novelSourceLabel(book.sections, ep), ep.outline);
        if (!ep.canvasId) continue;
        const canvas = await api.getCanvas(id, ep.canvasId);
        const script = canvas.nodes.find(n => n.id === 'novel-script')?.data;
        parts.push(canvas.nodes.find(n => n.id === 'novel-screenplay')?.data.prompt || script?.outputText || '');
        for (const shot of script?.scriptShots ?? []) parts.push([
          '### 镜 ' + shot.index + ' · ' + shot.title + ' · ' + shot.durationSec + ' 秒',
          shot.scene, shot.characters?.join('、'), shot.camera, shot.visualPrompt, shot.motionPrompt, shot.dialogue,
        ].filter(Boolean).join('\n\n'));
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([parts.join('\n\n')], { type: 'text/markdown;charset=utf-8' }));
      link.download = (title || '小说') + '-分集剧本.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) { setError(errorText(err)); }
  }

  function chooseMedia(type: 'image' | 'audio', value: string, select: (v: string) => void) {
    return <label>{type === 'image' ? tr('分镜图片', 'Keyframes') : tr('旁白配音', 'Voiceover')}
      <select value={value} onChange={e => select(e.target.value)}>
        <option value="">{tr('跟随项目设置', 'Project default')}</option>
        {mediaOptions(models, type).map(m => {
          const key = modelKey({ model: m.id, providerId: m.providerId });
          return <option key={key} value={key}>{m.displayName || m.name} · {m.providerId}</option>;
        })}
      </select>
    </label>;
  }
  const go = (canvasId: string) => {
    onClose();
    void navigate(buildWorkspacePath(id, 'canvas', canvasId));
  };
  return <dialog ref={dialog} className="otv-novel" aria-labelledby="novel-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div><h2 id="novel-title">{book ? title : tr('小说改编', 'Adapt a novel')}</h2>
        <small>{tr('Codex · 原著分析 / 分集剧本 / 分镜画布', 'Codex · Analysis / Episodes / Storyboards')}</small></div>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>{tr('关闭', 'Close')}</Button>
    </header>
    <div className="otv-novel-body">
      {!book ? <fieldset disabled={busy}>
        <div className="otv-novel-grid">
          <label>{tr('作品名', 'Title')}<input value={title} disabled={!!id} maxLength={100} onChange={e => setTitle(e.target.value)} /></label>
          <label>{tr('导入 TXT 或 Markdown', 'Import TXT or Markdown')}
            <input type="file" accept=".txt,.md" onChange={e => {
              const file = e.target.files?.[0];
              if (file) void readFile(file);
              e.target.value = '';
            }} /></label>
        </div>
        <label>{tr('小说正文', 'Manuscript')} · {text.trim().length.toLocaleString()} / 1,000,000
          <textarea rows={7} value={text} onChange={e => setText(e.target.value)}
            placeholder={tr('粘贴小说正文，可自动识别章回。没有标题的长文按段落切分。', 'Paste the novel here. Chapters are detected automatically.')} /></label>
        <label>{tr('改编要求', 'Direction')}
          <textarea rows={2} value={direction} maxLength={1200} onChange={e => setDirection(e.target.value)}
            placeholder={tr('例如，保留原著结局，都市悬疑风，减少旁白，每集结尾留悬念。', 'Style, pacing, characters and other instructions')} /></label>
        <div className="otv-novel-grid">
          <label>{tr('每集目标时长', 'Target length')}<select value={seconds} onChange={e => setSeconds(Number(e.target.value))}>
            {[15, 30, 45, 60, 90, 120, 180].map(s => <option key={s} value={s}>{s} s</option>)}</select></label>
          <label>{tr('画幅', 'Aspect ratio')}<select value={ratio} disabled={!!id} onChange={e => setRatio(e.target.value as AspectRatio)}>
            {['9:16', '16:9', '1:1'].map(r => <option key={r}>{r}</option>)}</select></label>
          {chooseMedia('image', image, setImage)}
          {chooseMedia('audio', audio, setAudio)}
        </div>
        <label className="otv-novel-check"><input type="checkbox" checked={h3} disabled={!ready} onChange={e => setH3(e.target.checked)} />
          {tr('视频用 AutoDL MiniMax H3，每镜最多 15 秒', 'Use AutoDL MiniMax H3, up to 15s per shot')}
          {!ready && tr('（需先启用 AutoDL）', ' (enable AutoDL first)')}</label>
        <label className="otv-novel-check"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />
          {tr('分析完成后连续生成所有分集剧本和画布', 'Automatically write all episodes after analysis')}</label>
      </fieldset> : <>
        <div className="otv-novel-status">
          <strong>{tr('已分析', 'Analyzed')} {book.nextSection} / {book.sections.length} {tr('段', 'sections')}</strong>
          <span>{done} / {book.episodes.length} {tr('集已生成', 'episodes ready')} · {book.options.seconds}s{tr(' / 集', ' each')}</span>
        </div>
        {!!book.world && <details open={done === 0 && !busy}>
          <summary>{tr('世界观与人物关系', 'World and cast')} · {book.entities.length} {tr('项设定', 'references')}</summary>
          <p>{book.world}</p>
          {book.entities.map(e => <p key={e.id}><b>{e.name}</b>　{e.description}</p>)}
        </details>}
        {book.episodes.map((ep, i) => <section className="otv-novel-episode" key={i}>
          <div className="otv-novel-status"><strong>{i + 1}. {ep.title}</strong>
            {ep.canvasId && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => go(ep.canvasId!)}>
              {ep.shots} {tr('镜', 'shots')} · {ep.duration}s　{tr('打开画布', 'Open canvas')}</Button>}</div>
          <small>{novelSourceLabel(book.sections, ep)}</small>
          {i === next && !planning ? <label>{tr('下一集大纲，可在生成前修改', 'Edit the next episode before writing')}
            <textarea rows={3} maxLength={1800} disabled={busy} value={outline} onChange={e => setOutline(e.target.value)} /></label> : <p>{ep.outline}</p>}
          {ep.recap && <small>{ep.recap}</small>}
        </section>)}
      </>}
      <small>{tr('正文按批次发给 Codex，每批分析和每集编写均使用账号额度。图片、视频和配音需另行运行。', 'Codex uses your account quota for each batch and episode. Run media nodes separately.')}</small>
    </div>
    {error && <p role="alert">{error}</p>}
    <footer>
      {busy ? <>
        <span role="status">{message || tr('正在读取…', 'Loading…')}</span>
        {message && <Button type="button" size="sm" variant="secondary" disabled={stopping} onClick={() => { paused.current = true; setStopping(true); }}>
          {stopping ? tr('将在本步完成后暂停', 'Pausing after this step') : tr('本步完成后暂停', 'Pause after this step')}</Button>}
      </> : <>
        {book && <Button type="button" variant="secondary" size="sm" onClick={() => go('canvas-1')}>{tr('设定画布', 'References')}</Button>}
        {!!book?.episodes.length && <Button type="button" variant="secondary" size="sm" onClick={() => void download()}>{tr('导出剧本 MD', 'Export MD')}</Button>}
        {(!book || planning) ? <Button type="button" variant="primary" size="sm"
          disabled={!book && (text.trim().length < 20 || text.trim().length > NOVEL_LIMIT)} onClick={() => void run(all ? 'all' : 'plan')}>
          {planning ? tr('继续分集', 'Resume') : all ? tr('分析并生成全剧', 'Write series') : tr('分析并规划分集', 'Plan episodes')}</Button>
          : next >= 0 && <>
            <Button type="button" variant="secondary" size="sm" disabled={!outline.trim()} onClick={() => void run('one')}>{tr('只生成下一集', 'Write next episode')}</Button>
            <Button type="button" variant="primary" size="sm" disabled={!outline.trim()} onClick={() => void run('all')}>{tr('生成剩余各集', 'Write all remaining')}</Button>
          </>}
      </>}
    </footer>
  </dialog>;
}
