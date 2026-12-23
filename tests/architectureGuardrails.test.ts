import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { assert, describe, it } from "vitest";

const DEFAULT_MAX_LINES = 620;
const RATCHET_MAX_LINES: Record<string, number> = {
  'src/components/StoryboardCanvas.tsx': 2485,
  'src/App.tsx': 1950,
  'src/components/EvidenceDrawer.tsx': 1230,
  'src/obsidian/vaultAdapter.ts': 1035,
  'src/components/WavyHoseNav.tsx': 1020,
  'src/core/store.ts': 660,
  'src/obsidian/main.ts': 635,
};

const files = new Set(ts.sys.readDirectory('src', ['.ts', '.tsx']).sort());
const modules = new Map<string, { dependencies: Set<string>; lines: number }>();

function resolveDependency(file: string, specifier: string) {
  if (!ts.isExternalModuleNameRelative(specifier)) return specifier;
  const path = posix.join(posix.dirname(file), specifier);
  if (files.has(path)) return path;
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler };
  return ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule?.resolvedFileName ?? path;
}

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const dependencies = new Set<string>();
  function visit(node: ts.Node) {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      specifier = node.name;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      specifier = node.arguments[0];
    }
    if (specifier && ts.isStringLiteralLike(specifier)) {
      dependencies.add(resolveDependency(file, specifier.text));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const lines = text.length ? source.getLineAndCharacterOfPosition(text.length - 1).line + 1 : 0;
  modules.set(file, { dependencies, lines });
}

function assertNone(label: string, violations: string[]) {
  assert(violations.length === 0, [label, ...violations.sort()].join('\n'));
}

function checkLayer(layer: string, forbidden: string[]) {
  const violations: string[] = [];
  for (const [file, { dependencies }] of modules) {
    if (!file.startsWith(`${layer}/`)) continue;
    for (const target of dependencies) {
      if (forbidden.some(path => target === path || target.startsWith(`${path}/`))) {
        violations.push(`${file} -> ${target}`);
      }
    }
  }
  assertNone(`Forbidden dependencies in ${layer}`, violations);
}

describe('Architecture guardrails', () => {
  it('has no static dependency cycles in src, including type imports', () => {
    const cycles: string[] = [];
    const indices = new Map<string, number>();
    const parent = new Map<string, string>();
    const stack: string[] = [];
    const onStack = new Set<string>();

    function reportComponent(root: string) {
      // A non-trivial SCC has an edge back to its root. The DFS tree supplies the path out.
      let tail = root;
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        if (member !== root && modules.get(member)!.dependencies.has(root)) tail = member;
      } while (member !== root);
      if (tail === root) return;

      const chain = [root];
      while (tail !== root) {
        chain.push(tail);
        tail = parent.get(tail)!;
      }
      chain.push(root);
      cycles.push(chain.reverse().join(' -> '));
    }

    // Tarjan's algorithm visits each module once, even when many paths share a dependency.
    function walk(file: string): number {
      const index = indices.size;
      indices.set(file, index);
      stack.push(file);
      onStack.add(file);
      let low = index;
      for (const next of modules.get(file)!.dependencies) {
        if (!files.has(next)) continue;
        if (next === file) {
          cycles.push(`${file} -> ${file}`);
        } else if (!indices.has(next)) {
          parent.set(next, file);
          low = Math.min(low, walk(next));
        } else if (onStack.has(next)) {
          low = Math.min(low, indices.get(next)!);
        }
      }
      if (low === index) reportComponent(file);
      return low;
    }

    for (const file of files) {
      if (!indices.has(file)) walk(file);
    }
    assert(cycles.length === 0, ['Static dependency cycles', ...cycles].join('\n'));
  });

  it('keeps core independent of React, Obsidian, components, server, API, shared types and app entry points', () => {
    checkLayer('src/core', [
      'react', 'react-dom', 'obsidian', 'src/components', 'src/obsidian', 'src/server', 'src/api',
      'src/types', 'src/App.tsx', 'src/main.tsx',
    ]);
  });

  it('keeps components independent of Obsidian, server and app entry points', () => {
    checkLayer('src/components', ['obsidian', 'src/obsidian', 'src/server', 'src/App.tsx', 'src/main.tsx']);
  });

  it('keeps Obsidian independent of server', () => {
    checkLayer('src/obsidian', ['src/server']);
  });

  it(`limits source files to ${DEFAULT_MAX_LINES} lines or their explicit ratchet`, () => {
    const oversized: string[] = [];
    for (const [file, { lines }] of modules) {
      if (file.endsWith('.d.ts')) continue;
      const limit = RATCHET_MAX_LINES[file] ?? DEFAULT_MAX_LINES;
      if (lines > limit) oversized.push(`${file} has ${lines} lines (max ${limit})`);
    }
    assertNone('Files over the line limit', oversized);
  });

  it('has no stale file-size ratchet entries', () => {
    const stale: string[] = [];
    for (const file of Object.keys(RATCHET_MAX_LINES)) {
      const current = modules.get(file);
      if (!current) stale.push(`${file} is missing`);
      else if (current.lines <= DEFAULT_MAX_LINES) {
        stale.push(`${file} has ${current.lines} lines (default max ${DEFAULT_MAX_LINES})`);
      }
    }
    assertNone('Stale entries in RATCHET_MAX_LINES', stale);
  });
});
