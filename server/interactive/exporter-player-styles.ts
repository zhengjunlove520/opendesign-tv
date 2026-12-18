/**
 * Standalone exported offline player stylesheet aligned with open-design-ui monochrome dark tokens.
 * Kept in its own module so exporter.ts stays well under the harness line budget.
 */
export const EXPORTER_PLAYER_STYLES = `
:root{
  --od-bg:#0a0a0a;--od-chrome:#121212;--od-panel:#1c1c1c;--od-card:#242424;--od-hover:#2e2e2e;
  --od-border:rgba(255,255,255,.10);--od-border-strong:rgba(255,255,255,.26);
  --od-strong:#ffffff;--od-text:#ededed;--od-muted:#a3a3a3;--od-dim:#737373;
  --od-action:#ffffff;--od-on-action:#121212;--od-success:#75ff77;
  --od-radius-sm:6px;--od-radius-md:8px;--od-radius-lg:12px;--od-radius-pill:9999px;
  --od-font:"Albert Sans","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  --od-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Consolas,monospace
}
*{box-sizing:border-box}
body{margin:0;color:var(--od-text);background:var(--od-bg);font:13px/1.45 var(--od-font);-webkit-font-smoothing:antialiased}
body,main{display:grid;place-items:center;height:100vh;height:100dvh;overflow:hidden}
main{width:100vw;grid-template-rows:auto minmax(0,1fr) auto;gap:8px;padding:0 16px 10px}
header{display:flex;align-items:center;gap:8px;width:100%;max-width:1280px;min-height:44px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.06);font-size:13px}
header strong{margin-right:auto;max-width:52%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--od-strong);font-weight:500;letter-spacing:-.01em}
header .scene-sep{color:var(--od-dim);font-weight:400;margin:0 6px}
header .scene-name{color:var(--od-muted);font-weight:400;font-size:12.5px}
#hud{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
#hud:empty{display:none}
.hud-pill{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:var(--od-radius-pill);background:rgba(255,255,255,.05);border:1px solid var(--od-border);color:var(--od-text);font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.hud-pill[data-on="true"] .hud-dot{width:6px;height:6px;border-radius:50%;background:var(--od-success);flex-shrink:0}
.hud-pill[data-on="false"]{color:var(--od-dim);background:transparent;border-color:rgba(255,255,255,.06)}
footer{display:flex;align-items:center;justify-content:center;gap:4px;flex-wrap:wrap;width:100%;max-width:1280px;min-height:34px;font-size:12px}
button{font:inherit;color:var(--od-text);background:rgba(255,255,255,.05);border:1px solid var(--od-border);border-radius:var(--od-radius-md);padding:0 11px;cursor:pointer;min-height:28px;display:inline-flex;align-items:center;justify-content:center;gap:6px;touch-action:manipulation;transition:background .15s ease,border-color .15s ease,color .15s ease}
button:hover:not(:disabled),button:focus-visible{background:rgba(255,255,255,.11);border-color:var(--od-border-strong);color:var(--od-strong);outline:none}
button:disabled{opacity:.38;cursor:not-allowed}
button.btn-primary{background:var(--od-action);color:var(--od-on-action);border-color:var(--od-action);font-weight:600}
button.btn-primary:hover:not(:disabled),button.btn-primary:focus-visible{background:#e6e6e6;border-color:#e6e6e6;color:var(--od-on-action)}
header button{font-size:12px;height:28px;padding:0 10px;border-radius:var(--od-radius-md);color:var(--od-muted)}
header button:hover:not(:disabled),header button:focus-visible{color:var(--od-strong)}
footer button{background:transparent;border-color:transparent;color:var(--od-dim);min-height:28px;padding:0 10px;border-radius:var(--od-radius-sm);font-size:12px}
footer button:hover:not(:disabled),footer button:focus-visible{background:rgba(255,255,255,.07);border-color:transparent;color:var(--od-strong)}
#stage{position:relative;isolation:isolate;container-type:size;container-name:stage;background:#111;overflow:hidden;border-radius:var(--od-radius-lg);box-shadow:0 20px 60px rgba(0,0,0,.72),0 0 0 1px rgba(255,255,255,.08)}
img,video{width:100%;height:100%;object-fit:contain;position:absolute;inset:0;z-index:-1}
#subtitle,#feedback{position:absolute;text-align:center;left:5%;width:90%;pointer-events:none;white-space:pre-line}
#subtitle{bottom:16px;font-size:clamp(13px,1.7vw,17px);line-height:1.45;color:var(--od-strong);text-shadow:0 1px 8px rgba(0,0,0,.92);padding:4px 10px}
#subtitle:empty,#feedback:empty{display:none}
#feedback{top:12px;left:50%;width:auto;max-width:86%;transform:translateX(-50%);padding:4px 11px;border-radius:var(--od-radius-pill);background:rgba(18,18,18,.80);border:1px solid var(--od-border);color:var(--od-strong);font-size:12px;backdrop-filter:blur(12px)}
#prompt{position:absolute;inset:auto 0 0 0;min-height:0;max-height:52%;background:linear-gradient(to top,rgba(10,10,10,.92) 0%,rgba(10,10,10,.62) 56%,rgba(10,10,10,0) 100%);display:flex;flex-direction:column;gap:6px;align-items:center;justify-content:safe flex-end;padding:34px 14px 14px;overflow:auto}
#prompt:empty,#tree[hidden],[hidden]{display:none}
#prompt .ending-meta{display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center;max-width:min(100%,420px);margin-bottom:4px}
#prompt .ending-tag{display:inline-flex;align-items:center;height:19px;padding:0 8px;border-radius:var(--od-radius-pill);background:rgba(255,255,255,.11);border:1px solid rgba(255,255,255,.16);color:var(--od-strong);font-size:10.5px;font-weight:500;letter-spacing:.03em}
#prompt .ending-title{font-size:15.5px;font-weight:600;color:var(--od-strong);letter-spacing:-.01em}
#prompt .ending-summary{font-size:12px;line-height:1.45;color:var(--od-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#prompt .prompt-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;width:min(100%,360px)}
#prompt .prompt-actions button{flex:1 1 120px;min-height:34px;font-size:12.5px}
#prompt > button{width:min(100%,380px);min-height:36px;padding:6px 12px;justify-content:flex-start;text-align:left;background:rgba(18,18,18,.78);border:1px solid rgba(255,255,255,.16);border-radius:10px;backdrop-filter:blur(14px);font-size:12.5px;line-height:1.35;flex-shrink:0}
#prompt > button:hover:not(:disabled),#prompt > button:focus-visible{background:rgba(36,36,36,.92);border-color:rgba(255,255,255,.45)}
#prompt > button#qte{width:min(100%,340px);min-height:40px;padding:8px 16px;justify-content:center;text-align:center;background:var(--od-action);color:var(--od-on-action);border-color:var(--od-action);font-weight:600;border-radius:var(--od-radius-lg);line-height:1.35}
#prompt .choice-key{display:inline-grid;place-items:center;width:19px;height:19px;border-radius:5px;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.14);font:600 10.5px/1 var(--od-mono);color:var(--od-muted);flex-shrink:0}
#prompt .choice-lock{margin-left:auto;font-size:11px;color:var(--od-dim);flex-shrink:0}
@container stage (min-width:580px){
  #prompt[data-kind="choices"]{flex-direction:row;flex-wrap:wrap;justify-content:center;align-items:stretch;padding:30px 20px 16px;gap:8px}
  #prompt[data-kind="choices"] > button{width:auto;min-width:170px;max-width:300px;flex:0 1 auto}
}
#quick:empty,#quick:has(#prompt:empty){display:none}#quick{width:100%;display:flex;justify-content:center}
#quick #prompt{position:static;min-height:0;max-height:none;flex-direction:row;flex-wrap:wrap;justify-content:center;padding:0;background:none;gap:4px}
#quick #prompt > button{width:auto;min-height:24px;padding:0 9px;font-size:11px;background:rgba(255,255,255,.03);border-color:rgba(255,255,255,.06);color:var(--od-dim);border-radius:var(--od-radius-sm)}
#quick #prompt > button:hover:not(:disabled){background:rgba(255,255,255,.08);border-color:var(--od-border);color:var(--od-text)}
#spots[data-mode]{position:absolute;inset:0;user-select:none;background:linear-gradient(to bottom,rgba(10,10,10,.36) 0%,transparent 20%,transparent 78%,rgba(10,10,10,.30) 100%)}
#spots[data-mode=character_walk]{cursor:crosshair}
.instruction{position:absolute;top:10px;left:50%;transform:translateX(-50%);width:max-content;max-width:90%;padding:4px 11px;border-radius:var(--od-radius-pill);background:rgba(18,18,18,.76);border:1px solid var(--od-border);color:var(--od-text);pointer-events:none;font-size:11.5px;backdrop-filter:blur(12px)}
.anchor{position:absolute;transform:translate(calc(var(--ax,50) * -1%),-50%);text-align:center}
.pin,.prop{font-size:12px;width:max-content;max-width:min(82%,240px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:5px 11px;border:1px solid rgba(255,255,255,.24);border-radius:var(--od-radius-pill);background:rgba(18,18,18,.76);color:var(--od-strong);box-shadow:0 4px 16px rgba(0,0,0,.45);backdrop-filter:blur(12px);min-height:30px}
.pin:hover:not(:disabled),.prop:hover:not(:disabled){background:rgba(255,255,255,.94);color:var(--od-on-action);border-color:#fff}
.pin:before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--od-strong);box-shadow:0 0 0 3px rgba(255,255,255,.20);margin-right:2px;flex-shrink:0}
.pin:hover:not(:disabled):before{background:var(--od-on-action)}
.prop{cursor:grab;touch-action:none;white-space:normal;border-radius:var(--od-radius-md);flex-direction:column;gap:2px;padding:6px 10px}.prop.dragging{cursor:grabbing;z-index:2;border-color:#fff}
.prop small{display:block;color:var(--od-muted);font-size:10.5px}
.drop{border:1.5px dashed rgba(255,255,255,.55);background:rgba(18,18,18,.52);border-radius:50%;display:grid;place-items:center;width:clamp(68px,15%,120px);aspect-ratio:1;padding:6px;font-size:11.5px;color:var(--od-text);pointer-events:none;backdrop-filter:blur(6px)}
.drop.over,.pin.near{border-color:#fff;background:rgba(255,255,255,.22);color:#fff}
.actor{pointer-events:none;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,.9);font-size:12px;white-space:nowrap}
.actor:before{content:attr(data-avatar);display:block;color:var(--accent,#fff);font-size:28px;line-height:1.1}
.actor meter:not([hidden]){display:block;width:48px;margin:auto;accent-color:#fff}
#stage:has(#spots[data-mode]) :is(#subtitle,#feedback),#stage:has(#prompt:not(:empty)) #subtitle{display:none}
#tree{position:absolute;inset:0;background:rgba(12,12,12,.92);backdrop-filter:blur(16px);display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:safe flex-start;padding:18px 14px;overflow:auto;z-index:3}
#tree .tree-head{display:flex;align-items:center;justify-content:space-between;gap:10px;width:min(100%,380px);padding-bottom:8px;border-bottom:1px solid var(--od-border);font-size:12px;color:var(--od-muted)}
#tree button{width:min(100%,380px);min-height:36px;justify-content:flex-start;background:var(--od-panel);border-color:var(--od-border);font-size:12.5px}
#tree button[aria-current=true]{border-color:var(--od-strong);background:var(--od-card);color:var(--od-strong)}
#play{position:absolute;bottom:24px;left:50%;transform:translateX(-50%);z-index:2;min-height:40px;padding:0 20px;border-radius:var(--od-radius-pill);background:rgba(18,18,18,.84);border:1px solid rgba(255,255,255,.28);color:#fff;backdrop-filter:blur(12px);box-shadow:0 10px 30px rgba(0,0,0,.55);white-space:nowrap}
header button[data-muted="true"]{color:var(--od-strong);border-color:var(--od-border-strong)}
#time{font-variant-numeric:tabular-nums;color:var(--od-dim);font-size:11.5px;margin-left:4px}
.spot{position:absolute;min-width:44px;min-height:44px;background:rgba(18,18,18,.72);border:1px solid rgba(255,255,255,.45);border-radius:var(--od-radius-md);padding:4px 8px;backdrop-filter:blur(8px)}
progress{width:100%;height:2px;position:absolute;bottom:0;left:0;border:none;background:rgba(255,255,255,.12);appearance:none}
progress::-webkit-progress-bar{background:rgba(255,255,255,.12)}
progress::-webkit-progress-value{background:rgba(255,255,255,.86)}
progress::-moz-progress-bar{background:rgba(255,255,255,.86)}
`.trim();
