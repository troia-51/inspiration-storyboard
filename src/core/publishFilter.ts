import type { AIBreakdown, BoardDocument, CanvasItem, RedlineStroke, SiteConfig, WorkspaceState } from './types.ts';
import { isStarRating, normalizeAssetPath } from './types.ts';
import { orderBoards } from './boardOrder.ts';

// Keep the public format explicit. Local JSON can contain extra fields from editing tools.
function publicBreakdown(data: AIBreakdown): AIBreakdown {
  const { sourceKind } = data;
  switch (sourceKind) {
    case 'x': {
      const { problem, tradeoff, agentPattern, boundary, openQuestion } = data;
      return { sourceKind, problem, tradeoff, agentPattern, boundary, openQuestion };
    }
    case 'pinterest': {
      const { layout, palette, typography, whyItWorks } = data;
      return { sourceKind, layout, palette, typography, whyItWorks };
    }
    case 'github': {
      const { purpose, replaces, whenToUse, friction } = data;
      return { sourceKind, purpose, replaces, whenToUse, friction };
    }
    case 'other': {
      const { keyTakeaway, tradeoff, whenToUse } = data;
      return { sourceKind, keyTakeaway, tradeoff, whenToUse };
    }
  }
}

function publicStroke({ id, points, color, width, kind, seed, label }: RedlineStroke): RedlineStroke {
  const stroke: RedlineStroke = { id, points: points.map(([x, y]) => [x, y]) };
  if (color !== undefined) stroke.color = color;
  if (width !== undefined) stroke.width = width;
  if (kind !== undefined) stroke.kind = kind;
  if (seed !== undefined) stroke.seed = seed;
  if (label !== undefined) stroke.label = label;
  return stroke;
}

export function buildPublicSnapshot(site: SiteConfig, boards: BoardDocument[]): {
  snapshot: WorkspaceState;
  referencedAssets: string[];
} {
  const assets = new Set<string>();
  function asset(value?: string) {
    const path = normalizeAssetPath(value);
    if (path) assets.add(path);
    return path ?? undefined;
  }

  function publicItem(item: CanvasItem): CanvasItem {
    const { id, x, y, width, sourceKind, title, url, description, notes, createdAt, verdict,
      xData, articleData, pinterestData, githubData, screenshotData } = item;
    const result: CanvasItem = {
      id, x, y, width, sourceKind, title, url, description, notes, createdAt, verdict,
      tags: [...item.tags], thumbnailAsset: asset(item.thumbnailAsset),
    };
    if (item.rating !== undefined && isStarRating(item.rating)) result.rating = item.rating;
    if (xData) {
      const { tweetId, authorName, handle, verified, text, createdAt, article } = xData;
      const { replies, reposts, likes, views } = xData.metrics;
      result.xData = {
        tweetId, authorName, handle, verified, text, createdAt,
        metrics: { replies, reposts, likes, views },
        avatarAsset: asset(xData.avatarAsset),
        mediaAssets: xData.mediaAssets.map(asset).filter(path => path !== undefined),
        article: article && {
          title: article.title, previewText: article.previewText, coverAsset: asset(article.coverAsset),
        },
      };
    }
    if (articleData) {
      const { content, excerpt, author, siteName, publishedAt, truncated, mediaAssets } = articleData;
      result.articleData = {
        content, excerpt, author, siteName, publishedAt, truncated,
        mediaAssets: mediaAssets.map(asset).filter(path => path !== undefined),
      };
    }
    if (pinterestData) {
      result.pinterestData = { description: pinterestData.description, imageAsset: asset(pinterestData.imageAsset) };
    }
    if (githubData) {
      const { owner, repo, description, stars, forks, language, topics, ogAsset,
        entityKind, body, ref, filePath, number, state, author, truncated } = githubData;
      result.githubData = {
        owner, repo, description, stars, forks, language, topics: topics?.slice(), ogAsset: asset(ogAsset),
        entityKind, body, ref, filePath, number, state, author, truncated,
      };
    }
    const imageAsset = asset(screenshotData?.imageAsset);
    if (imageAsset) result.screenshotData = { imageAsset, caption: screenshotData?.caption };
    return result;
  }

  const published = boards.filter(board => board.published === true).map(board => {
    const { id, slug, title, description, updatedAt } = board;
    // Strip private local Vault note cards and any notes/connections attached to them.
    const removedVaultIds = new Set(board.items.filter(item => Boolean(item.vaultLink)).map(item => item.id));
    function publicNote(note: { sourceItemId?: string }) {
      return note.sourceItemId === undefined || !removedVaultIds.has(note.sourceItemId);
    }
    const items = board.items.filter(item => !item.vaultLink).map(publicItem);
    const aiNotes = board.aiNotes
      .filter(publicNote)
      .map(({ id, x, y, width, sourceItemId, title, commentary, breakdown, verdict }) => ({
        id, x, y, width, sourceItemId, title, commentary, breakdown: publicBreakdown(breakdown),
        ...(verdict === 'keep' || verdict === 'reject' ? { verdict } : {}),
      }));
    const judgmentNotes = board.judgmentNotes
      .filter(publicNote)
      .map(({ id, x, y, width, sourceItemId, text, verdict }) =>
        ({ id, x, y, width, sourceItemId, text, ...(verdict === 'keep' || verdict === 'reject' ? { verdict } : {}) }));
    const keptNodeIds = new Set([
      ...items.map(n => n.id),
      ...aiNotes.map(n => n.id),
      ...judgmentNotes.map(n => n.id),
    ]);
    const connections = board.connections
      .filter(edge => keptNodeIds.has(edge.fromId) && keptNodeIds.has(edge.toId))
      .map(({ id, fromId, toId, label, style, bend }) =>
        ({ id, fromId, toId, label, style, ...(bend ? { bend: [bend[0], bend[1]] as [number, number] } : {}) }));
    return {
      id, slug, title, description, updatedAt, published: true,
      items,
      aiNotes,
      judgmentNotes,
      connections,
      ...(board.strokes === undefined ? {} : { strokes: board.strokes.map(publicStroke) }),
      ...(board.texts === undefined ? {} : {
        texts: board.texts.map(({ id, x, y, text, fontSize, color }) =>
          ({ id, x, y, text, fontSize, ...(color !== undefined ? { color } : {}) })),
      }),
    };
  });
  const { title, subtitle, author, handle, bio } = site;
  const publicSite: SiteConfig = { title, subtitle, author, handle, bio };
  if (site.boardOrder !== undefined) {
    const publishedSlugs = new Set(published.map(board => board.slug));
    publicSite.boardOrder = [...new Set(site.boardOrder.filter(slug => publishedSlugs.has(slug)))];
  }
  return {
    snapshot: { mode: 'public', site: publicSite, boards: orderBoards(published, site.boardOrder), inbox: [] },
    referencedAssets: [...assets].sort(),
  };
}
