#!/usr/bin/env python3
"""Plan or publish staged templates into the preview catalog.

Design goals:
- Idempotent & editorial-safe: preserves manual Prism card order, `isVisible`,
  CMS-only cards, custom cover/preview media URLs, and SEO copy.
- Safe by default: newly synced Git templates default to `isVisible: false`
  so editors can review new templates before promotion.
- Production releases require a separate manual step.
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any

from prism_dev_warp import PrismDevWarpClient, PrismWarpConfig, PrismWarpError

DISPLAY_NAME = json.loads((Path(__file__).resolve().parents[1] / "shared/brand.json").read_text(encoding="utf-8"))["brand"]["displayName"]
PAGE_ID = "templates.opentv"
SUPPORTED_LOCALES = ("zh-CN", "en-US")


def _extract_localized(card: dict[str, Any], locale: str) -> dict[str, Any]:
    i18n = card.get("i18n")
    if isinstance(i18n, dict):
        exact = i18n.get(locale)
        if isinstance(exact, dict):
            return exact
        base = locale.split("-")[0].lower()
        for k, v in i18n.items():
            if isinstance(v, dict) and k.lower().startswith(f"{base}-"):
                return v
    return {}


def _build_git_card_for_locale(
    entry: dict[str, Any],
    locale: str,
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    raw = entry["card"]
    bundle = entry.get("bundle") or {}
    loc = _extract_localized(raw, locale)

    nodes = raw.get("nodes") if isinstance(raw.get("nodes"), list) else []
    edges = raw.get("edges") if isinstance(raw.get("edges"), list) else []

    merged: dict[str, Any] = copy.deepcopy(existing) if isinstance(existing, dict) else {}

    # Preserve editorial fields if already customized in Prism; fill sensible defaults for new cards
    is_new = existing is None
    merged["id"] = entry["id"]
    merged["source"] = "git"
    merged["isVisible"] = bool(existing.get("isVisible", False)) if not is_new else False

    def set_if_missing_or_empty(key: str, value: Any) -> None:
        if value is None or value == "":
            return
        if is_new or not merged.get(key):
            merged[key] = value

    set_if_missing_or_empty("name", loc.get("name") or raw.get("name") or entry["id"])
    set_if_missing_or_empty("summary", loc.get("description") or raw.get("description") or "")
    set_if_missing_or_empty("badge", loc.get("badge") or raw.get("badge"))
    set_if_missing_or_empty("coverImageUrl", raw.get("coverImageUrl"))
    set_if_missing_or_empty("previewVideoUrl", raw.get("previewVideoUrl"))

    # Git-owned technical metadata stays synced on every deploy
    merged["category"] = raw.get("category") or "short-drama"
    if raw.get("kind"):
        merged["kind"] = raw["kind"]
    merged["aspectRatio"] = raw.get("aspectRatio") or "9:16"
    merged["author"] = raw.get("author") or DISPLAY_NAME
    if raw.get("estCost"):
        merged["estCost"] = raw["estCost"]
    merged["nodeCount"] = int(raw.get("nodeCount") or len(nodes))
    merged["canvasCount"] = int(raw.get("canvasCount") or 1)
    tags = loc.get("tags") or raw.get("tags") or []
    if isinstance(tags, list):
        merged["tags"] = [str(t) for t in tags if str(t).strip()]
    if raw.get("posterGradient"):
        merged["posterGradient"] = raw["posterGradient"]
    if raw.get("posterAccent"):
        merged["posterAccent"] = raw["posterAccent"]
    if loc.get("posterTag") or raw.get("posterTag"):
        merged["posterTag"] = loc.get("posterTag") or raw.get("posterTag")
    if isinstance(raw.get("creationPrompt"), str):
        prompt = raw["creationPrompt"].strip()[:8000]
        if prompt:
            merged["creationPrompt"] = prompt
    set_if_missing_or_empty("durationLabel", raw.get("durationLabel"))
    set_if_missing_or_empty("episodesLabel", raw.get("episodesLabel"))
    set_if_missing_or_empty("sourceUrl", raw.get("sourceUrl"))
    if isinstance(raw.get("models"), list):
        models = [str(m).strip() for m in raw["models"] if isinstance(m, str) and m.strip()]
        if models:
            merged["models"] = models
    if isinstance(raw.get("beats"), list) and raw["beats"]:
        if is_new or not merged.get("beats"):
            merged["beats"] = copy.deepcopy(raw["beats"])
    if raw.get("workflowMode") in ("canvas", "agent-remix"):
        merged["workflowMode"] = raw["workflowMode"]
    if isinstance(raw.get("featured"), bool) and (is_new or "featured" not in merged):
        merged["featured"] = raw["featured"]

    if bundle.get("sha256"):
        merged["bundleUrl"] = bundle["url"]
        merged["bundleSha256"] = bundle["sha256"]
        merged["bundleBytes"] = int(bundle["bytes"])
    else:
        merged.pop("bundleUrl", None)
        merged.pop("bundleSha256", None)
        merged.pop("bundleBytes", None)

    if nodes:
        merged["workflow"] = {"nodes": nodes, "edges": edges}

    if raw.get("createdAt") and not merged.get("createdAt"):
        merged["createdAt"] = raw["createdAt"]
    if raw.get("updatedAt"):
        merged["updatedAt"] = raw["updatedAt"]

    return merged


def merge_editorial_content(
    current_content: dict[str, Any],
    manifest: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Merge staged manifest entries into existing Prism editorial content."""
    next_content: dict[str, Any] = copy.deepcopy(current_content) if isinstance(current_content, dict) else {}
    entries: list[dict[str, Any]] = manifest.get("templates", [])
    withdrawn_ids = set(manifest.get("withdrawn", []))

    summary: dict[str, Any] = {
        "locales": {},
        "totalChanged": 0,
    }

    for locale in SUPPORTED_LOCALES:
        page = next_content.get(locale)
        if not isinstance(page, dict):
            page = {"pageId": PAGE_ID, "templates": []}
        page["pageId"] = PAGE_ID
        existing_list = page.get("templates")
        if not isinstance(existing_list, list):
            existing_list = []

        existing_by_id: dict[str, dict[str, Any]] = {}
        for item in existing_list:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                existing_by_id[item["id"]] = item

        git_by_id = {e["id"]: e for e in entries}
        result_list: list[dict[str, Any]] = []
        seen: set[str] = set()
        added: list[str] = []
        updated: list[str] = []
        unchanged: list[str] = []
        removed: list[str] = []
        preserved_cms_only: list[str] = []

        # 1. Preserve existing order for cards still present or CMS-only
        for item in existing_list:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            tid = item["id"]
            if tid in git_by_id:
                new_card = _build_git_card_for_locale(git_by_id[tid], locale, item)
                result_list.append(new_card)
                seen.add(tid)
                if new_card != item:
                    updated.append(tid)
                else:
                    unchanged.append(tid)
            elif tid in withdrawn_ids and item.get("source") == "git":
                removed.append(tid)
            else:
                result_list.append(copy.deepcopy(item))
                seen.add(tid)
                preserved_cms_only.append(tid)

        # 2. Append brand-new Git templates (default isVisible: false)
        for entry in entries:
            tid = entry["id"]
            if tid in seen:
                continue
            new_card = _build_git_card_for_locale(entry, locale, None)
            result_list.append(new_card)
            seen.add(tid)
            added.append(tid)

        page["templates"] = result_list
        next_content[locale] = page
        changed_count = len(added) + len(updated) + len(removed)
        summary["totalChanged"] += changed_count
        summary["locales"][locale] = {
            "added": added,
            "updated": updated,
            "unchanged": unchanged,
            "removed": removed,
            "preservedCmsOnly": preserved_cms_only,
        }

    return next_content, summary


def verify_dev_channel_readback(
    channel_doc: dict[str, Any],
    manifest: dict[str, Any],
    *,
    resource_id: str,
    expected_publication_id: str | None = None,
) -> str:
    pub_id = channel_doc.get("publicationId")
    if not isinstance(pub_id, str) or not pub_id.strip():
        raise PrismWarpError("preview catalog readback is missing a non-empty publicationId")
    if expected_publication_id and pub_id != expected_publication_id:
        raise PrismWarpError(
            f"preview catalog readback publicationId mismatch: got {pub_id}, expected {expected_publication_id}"
        )
    if channel_doc.get("resourceId") and channel_doc.get("resourceId") != resource_id:
        raise PrismWarpError(
            f"preview catalog readback resourceId mismatch: got {channel_doc.get('resourceId')}, expected {resource_id}"
        )
    content = channel_doc.get("content")
    if not isinstance(content, dict) or not content:
        raise PrismWarpError("preview catalog readback is missing content map")

    expected_ids = {
        str(entry["id"])
        for entry in manifest.get("templates", [])
        if isinstance(entry, dict) and entry.get("id")
    }
    for locale in SUPPORTED_LOCALES:
        page = content.get(locale)
        if not isinstance(page, dict) or page.get("pageId") != PAGE_ID:
            raise PrismWarpError(f"preview catalog readback missing page {PAGE_ID} for locale {locale}")
        cards = page.get("templates")
        if not isinstance(cards, list):
            raise PrismWarpError(f"preview catalog readback templates for locale {locale} is not a list")
        present_ids = {str(c.get("id")) for c in cards if isinstance(c, dict) and c.get("id")}
        missing_ids = sorted(expected_ids - present_ids)
        if missing_ids:
            raise PrismWarpError(
                f"preview catalog readback for locale {locale} is missing synced templates: {missing_ids}"
            )
    return pub_id


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"Plan or publish staged {DISPLAY_NAME} templates to preview catalog")
    parser.add_argument("--staged-dir", required=True, help="Directory produced by template-publication.ts --stage-prism")
    parser.add_argument("--mode", choices=("plan", "publish"), default="plan")
    parser.add_argument("--commit-message", default="", help="Optional Prism editorial commit message")
    args = parser.parse_args(argv)

    staged_dir = Path(args.staged_dir).resolve()
    manifest_path = staged_dir / "opentv-templates.json"
    if not manifest_path.is_file():
        print(f"ERROR: Missing staged manifest: {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    config = PrismWarpConfig.from_env()
    client = PrismDevWarpClient(config)

    whoami = client.whoami()
    print(f"Authenticated Prism dev token (workspace={config.workspace_id}, resource={config.resource_id}, subject={whoami.get('name') or whoami.get('id') or 'ok'})")

    editorial = client.get_editorial()
    current_content = editorial.get("content") or {}
    default_locale = editorial.get("defaultLocale") or "zh-CN"
    schema_id = editorial.get("schemaId")
    base_version_id = editorial.get("versionId") or editorial.get("baseVersionId")

    next_content, summary = merge_editorial_content(current_content, manifest)
    print(json.dumps({"mode": args.mode, "commit": manifest.get("commit"), **summary}, indent=2, ensure_ascii=False))

    if args.mode == "plan":
        print("Plan complete (no changes published).")
        return 0

    if summary["totalChanged"] == 0:
        print("No editorial differences detected; skipping Prism dev publish.")
        return 0

    short_sha = str(manifest.get("commit", ""))[:8] or "manual"
    commit_msg = args.commit_message.strip() or f"sync opentv templates ({short_sha})"
    result = client.publish_editorial_dev(
        content=next_content,
        default_locale=default_locale,
        schema_id=schema_id,
        base_version_id=base_version_id,
        commit_message=commit_msg,
    )
    print(f"Published {DISPLAY_NAME} templates to preview catalog: {json.dumps(result, ensure_ascii=False)[:400]}")

    expected_pub_id = result.get("publicationId") or (
        result.get("publication", {}).get("id") if isinstance(result.get("publication"), dict) else None
    )
    channel_doc = client.get_dev_channel_main()
    pub_id = verify_dev_channel_readback(
        channel_doc,
        manifest,
        resource_id=config.resource_id,
        expected_publication_id=str(expected_pub_id) if expected_pub_id else None,
    )
    print(f"Verified preview catalog readback (publicationId={pub_id})")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PrismWarpError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
