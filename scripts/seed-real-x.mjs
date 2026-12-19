// Run from the project root with Node 22.18+ (native TypeScript imports).
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchUrlToInboxItem, saveBase64ImageAsset } from '../src/server/fetchers.ts';
import { ContentRepository } from '../src/server/localApiPlugin.ts';

const posts = [
  ['guide', 'https://x.com/trq212/status/2073100352921215386', 240, 60],
  ['spec', 'https://x.com/trq212/status/2132202069406994826', 40, 680],
  ['feedback', 'https://x.com/poteto/status/2132243920314872156', 500, 680],
  ['reply', 'https://x.com/trq212/status/2132248324430610777', 960, 680],
  ['threads', 'https://x.com/trq212/status/2132229260370989078', 200, 1180],
];

function debate(items) {
  return {
    slug: 'agent-spec-debate',
    title: 'Spec First vs. Iterate Live',
    description: 'Thariq and Lauren debate how to start complex projects with coding agents.',
    published: true,
    items,
    aiNotes: [
      {
        id: 'guide-read', sourceItemId: 'guide', title: 'Which unknowns to surface first?',
        x: 720, y: 80, width: 380,
        commentary: 'My read: Thariq frames prompting as mapping unknowns before the agent guesses silently. ' +
          'Risk: maps go stale the second real code pushes back.\n\nQuestions:\n' +
          '1. Which 3 unknowns actually break the build if guessed wrong?\n' +
          '2. Which ones only show up once you click a live prototype?',
        breakdown: {
          sourceKind: 'x',
          problem: 'When the brief leaves a decision open, the agent makes it.',
          tradeoff: 'Code reveals constraints. A working prototype can reveal preferences.',
          agentPattern: 'Ask the agent which three assumptions could break the workflow.',
          boundary: 'Revisit assumptions as soon as the code contradicts them.',
        },
      },
      {
        id: 'spec-analysis', sourceItemId: 'spec', title: 'Where to lock invariants vs. prototype?',
        x: 680, y: 1180, width: 400,
        commentary: "Here's where I'd draw the line. If I drag a card and reload, it has to stay put. " +
          "I'd write that into the spec.\n\nShould the card snap to a grid? Give me ten seconds with both " +
          "versions and I'll tell you more than I could in a page of notes.",
        breakdown: {
          sourceKind: 'x',
          problem: 'A card must stay where you drop it, even after a reload.',
          tradeoff: 'Try free placement and grid snapping before choosing a default.',
          agentPattern: 'Have the agent save card positions on drop, then prototype both options.',
          boundary: 'Keep saved positions intact as you fine-tune the drag behavior.',
        },
      },
    ],
    judgmentNotes: [
      {
        id: 'pink-poteto', sourceItemId: 'feedback', x: 690, y: 855, width: 270,
        text: "I love Lauren's angle here: get to something tangible first so real feedback starts. " +
          "Don't write a 5-page spec in the dark.",
      },
      {
        id: 'my-next-test', sourceItemId: 'threads', x: 960, y: 1365, width: 300,
        text: 'My operating rule: lock only the 3 invariants that cannot break, ship one runnable slice immediately, ' +
          'then iterate with real screenshots.',
      },
    ],
    connections: [
      ['guide', 'spec'],
      ['guide', 'feedback'],
      ['spec', 'feedback'],
      ['feedback', 'reply'],
      ['spec', 'threads'],
      ['threads', 'spec-analysis'],
    ].map(([fromId, toId]) => ({ id: fromId + '-' + toId, fromId, toId, style: 'curved' })),
    strokes: [{
      id: 'feedback-loop', color: '#b8255f', width: 2.6,
      points: [
        [675, 786], [715, 786], [754, 787], [790, 789], [824, 793], [850, 798], [865, 805],
        [870, 812], [867, 818], [856, 824], [838, 829], [807, 834], [772, 838], [729, 841],
        [683, 842], [638, 841], [599, 839], [566, 835], [538, 830], [521, 824], [516, 817],
        [519, 810], [532, 803], [554, 797], [588, 792], [627, 788], [655, 786], [675, 786],
      ],
    }],
  };
}

// A single local colour swatch gives the draft an asset that no public card references.
const swatch = 'data:image/gif;base64,R0lGODlhAQABAIAAAOOaeQAAACwAAAAAAQABAAACAkQBADs=';

export async function seedRealX(rootDir, options = {}) {
  const repo = new ContentRepository(rootDir);
  const { boards } = await repo.readWorkspace();
  const hasBoard = slug => boards.some(board => board.slug === slug || board.id === slug);
  // Existing documents belong to the editor, including an intentionally emptied inbox.
  if (!hasBoard('agent-spec-debate')) {
    const items = [];
    for (const [id, url, x, y] of posts) {
      const item = await fetchUrlToInboxItem(url, repo.assetsDir, options);
      if (item.notes || !item.xData?.avatarAsset || (id === 'guide' && !item.xData.article?.coverAsset)) {
        throw new Error(`Could not capture the full post at ${url}. No public board was created. Try again later.`);
      }
      items.push({ ...item, id, x, y, width: 412, tags: ['Agents', 'Iteration', 'Specs'], verdict: id === 'feedback' ? 'keep' : 'none' });
    }
    await repo.createBoard(debate(items));
  }
  if (!hasBoard('visual-taste-draft')) {
    const imageAsset = await saveBase64ImageAsset(swatch, repo.assetsDir);
    await repo.createBoard({
      slug: 'visual-taste-draft', title: 'Palette Studies', description: 'Private draft', published: false,
      items: [{
        id: 'draft-swatch', x: 80, y: 80, width: 300, sourceKind: 'screenshot',
        title: 'Terracotta Swatch', screenshotData: { imageAsset }, thumbnailAsset: imageAsset,
        tags: ['Palette'], createdAt: new Date().toISOString(), verdict: 'none',
      }],
    });
  }
  if (!existsSync(join(repo.contentDir, 'site.json'))) {
    await repo.saveSite({
      title: 'Inspiration & Engineering', subtitle: 'Field notes & visual storyboard',
      author: '', handle: '', bio: 'Primary sources, trade-offs, and things to test next.',
    });
  }
  if (!existsSync(join(repo.contentDir, 'inbox.json'))) {
    await repo.addInboxItem({
      id: 'inbox-fxembed', sourceKind: 'github', title: 'FxEmbed/FxEmbed',
      url: 'https://github.com/FxEmbed/FxEmbed', tags: ['To review'],
      notes: 'Compare article cover metadata vs. standard post media attachments.', createdAt: new Date().toISOString(),
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await seedRealX(process.cwd());
    process.stdout.write('Seed data is ready. Existing files were preserved.\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
