import { BRAND } from '../../../../shared/brand.ts';
import React from 'react';

export interface TemplateRecommendationItem {
  id: string;
  name: string;
  description: string;
  category?: string;
  aspectRatio?: string;
  estimatedCost?: string;
  promptStarter?: string;
  tags?: string[];
  nodeCount?: number;
  pipeline?: string[];
  cloneUrl?: string;
}

export interface TemplateRecommendationCardProps {
  title?: string;
  subtitle?: string;
  templates: TemplateRecommendationItem[];
  onCloneTemplate?: (template: TemplateRecommendationItem) => void;
  onOpenStudio?: () => void;
}

export function TemplateRecommendationCard({
  title = `${BRAND.displayName} 工业化视频模板推荐`,
  subtitle = `一键复刻到 DSH 右侧分屏 ${BRAND.displayName} 无限画布，串联关键帧、视频、配音与成片导出`,
  templates,
  onCloneTemplate,
  onOpenStudio,
}: TemplateRecommendationCardProps): React.ReactElement {
  return (
    <section className="opentv-dsh-card" data-opentv-card="template-recommendation">
      <header className="opentv-dsh-card-head">
        <div className="opentv-dsh-card-heading">
          <div className="opentv-dsh-card-eyebrow">
            <span className="opentv-dsh-card-eyebrow-dot" />
            <span>{BRAND.displayName} Studio · Split-Screen Canvas</span>
          </div>
          <h3 className="opentv-dsh-card-title">{title}</h3>
          <p className="opentv-dsh-card-subtitle">{subtitle}</p>
        </div>
        {onOpenStudio ? (
          <button
            type="button"
            className="opentv-dsh-icon-btn"
            onClick={onOpenStudio}
          >
            在右屏打开画布
          </button>
        ) : null}
      </header>

      <div className="opentv-dsh-card-list">
        {templates.map((tpl) => {
          const costBadge = tpl.estimatedCost ?? '$0.30 · Local H3 Free';
          return (
            <article key={tpl.id} className="opentv-dsh-tpl-item">
              <div className="opentv-dsh-tpl-badges">
                {tpl.aspectRatio ? (
                  <span className="opentv-dsh-tpl-ratio">{tpl.aspectRatio}</span>
                ) : null}
                <span className="opentv-dsh-tpl-cost">{costBadge}</span>
              </div>

              <div className="opentv-dsh-tpl-meta">
                <span className="opentv-dsh-tpl-name">{tpl.name}</span>
              </div>

              {tpl.description ? (
                <p className="opentv-dsh-tpl-desc">{tpl.description}</p>
              ) : null}

              {tpl.pipeline?.length ? (
                <div className="opentv-dsh-tpl-pipeline" aria-label="Workflow steps">
                  {tpl.pipeline.slice(0, 4).map((step, index) => (
                    <React.Fragment key={`${tpl.id}-step-${step}-${index}`}>
                      {index > 0 ? <span className="opentv-dsh-tpl-arrow">→</span> : null}
                      <span className="opentv-dsh-tpl-step">{step}</span>
                    </React.Fragment>
                  ))}
                  {tpl.pipeline.length > 4 ? (
                    <span className="opentv-dsh-tpl-arrow">+{tpl.pipeline.length - 4}</span>
                  ) : null}
                </div>
              ) : null}

              {(tpl.tags?.length || tpl.nodeCount) ? (
                <div className="opentv-dsh-tpl-tags">
                  {(tpl.tags ?? []).slice(0, 3).map((tag) => (
                    <span key={`${tpl.id}-tag-${tag}`} className="opentv-dsh-tpl-tag">
                      #{tag}
                    </span>
                  ))}
                  {tpl.nodeCount ? (
                    <span className="opentv-dsh-tpl-tag">{tpl.nodeCount} 节点</span>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                className="opentv-dsh-clone-btn"
                onClick={() => onCloneTemplate?.(tpl)}
              >
                一键复刻并在右屏打开画布
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
