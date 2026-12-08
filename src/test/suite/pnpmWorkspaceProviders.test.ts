import * as assert from 'assert';
import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import {
  PnpmWorkspaceHoverProvider,
  PnpmWorkspaceCompletionProvider,
  PnpmWorkspaceDiagnosticsProvider,
} from '../../pnpmWorkspaceProviders';

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function createPnpmWorkspaceDocument(content: string): Promise<vscode.TextDocument> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm-ws-test-'));
  const filePath = path.join(tmpDir, 'pnpm-workspace.yaml');
  fs.writeFileSync(filePath, content, 'utf8');
  const uri = vscode.Uri.file(filePath);
  return vscode.workspace.openTextDocument(uri);
}

suite('pnpm 12 configuration', () => {
  test('completes store index formats and documents split configuration', async () => {
    const settings = await createPnpmWorkspaceDocument('storeIndexFormat: \ninclude:\n');
    const items = await new PnpmWorkspaceCompletionProvider().provideCompletionItems(
      settings, new vscode.Position(0, 'storeIndexFormat: '.length)
    );
    assert.ok(Array.isArray(items));
    assert.deepStrictEqual(items.map(({ label }) => label), ['sqlite', 'files']);

    const hover = await new PnpmWorkspaceHoverProvider().provideHover(settings, new vscode.Position(1, 3));
    const info = hover?.contents[0];
    assert.ok(info instanceof vscode.MarkdownString);
    assert.match(info.value, /12\.15\.0/);
    assert.match(info.value, /https:\/\/pnpm.io\/config-includes/);
  });

  test('completes known nested keys without flattening or leaking them to other maps', async () => {
    const doc = await createPnpmWorkspaceDocument('lockfile:\n  for\nnodePackageMap:\n  mode: \nstore\n');
    const provider = new PnpmWorkspaceCompletionProvider();
    const keys = await provider.provideCompletionItems(doc, new vscode.Position(1, 5));
    assert.ok(Array.isArray(keys));
    assert.deepStrictEqual(keys.map(({ label }) => label), ['format']);
    const values = await provider.provideCompletionItems(doc, new vscode.Position(3, 8));
    assert.ok(Array.isArray(values));
    assert.deepStrictEqual(values.map(({ label }) => label), ['off', 'write-only', 'load']);
    const root = await provider.provideCompletionItems(doc, new vscode.Position(4, 5));
    assert.ok(Array.isArray(root) && root.some(({ label }) => label === 'storeIndexFormat'));
  });

  test('validates pnpm 12 enums without treating arbitrary YAML maps as settings', async () => {
    const doc = await createPnpmWorkspaceDocument([
      'virtualStoreType: global',
      'storeIndexFormat: files # shared store',
      'include:',
      '  ./catalog.yaml: [catalog]',
      'sideEffectsCache: { key: { excludeNodeVersion: true } }',
      'lockfile:',
      '  format: invalid',
      'overrides:',
      '  format: npm:other-package',
    ].join('\n'));
    const provider = new PnpmWorkspaceDiagnosticsProvider();
    try {
      provider.updateDiagnostics(doc);
      const result = provider.getDiagnostics(doc);
      assert.strictEqual(result.length, 1);
      assert.match(result[0].message, /Invalid value "invalid" for "format"/);
    } finally {
      provider.dispose();
    }
  });
});

// ─── Hover Provider ───────────────────────────────────────────────────────────

suite('PnpmWorkspaceHoverProvider', () => {
  const provider = new PnpmWorkspaceHoverProvider();

  test('returns Hover for "packages" workspace field', async () => {
    const doc = await createPnpmWorkspaceDocument('packages:\n  - "apps/*"\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position);
    assert.ok(result instanceof vscode.Hover, 'Should return a Hover instance');
  });

  test('returns Hover for camelCase setting "nodeLinker"', async () => {
    const doc = await createPnpmWorkspaceDocument('nodeLinker: hoisted\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position) as vscode.Hover;
    assert.ok(result, 'Hover should not be null');
    const content = result.contents[0];
    const text = content instanceof vscode.MarkdownString ? content.value : String(content);
    assert.ok(text.includes('nodeLinker'), 'Hover content should mention the key name');
  });

  test('returns Hover for "allowBuilds" (consolidated build deps)', async () => {
    const doc = await createPnpmWorkspaceDocument('allowBuilds:\n  esbuild: true\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position) as vscode.Hover;
    assert.ok(result, 'Hover should not be null');
    const content = result.contents[0];
    const text = content instanceof vscode.MarkdownString ? content.value : String(content);
    assert.ok(text.includes('allowBuilds'), 'Hover content should mention "allowBuilds"');
  });

  test('returns Hover for "packageConfigs" (per-subproject overrides)', async () => {
    const doc = await createPnpmWorkspaceDocument('packageConfigs:\n  "@my/web":\n    nodeLinker: hoisted\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position) as vscode.Hover;
    assert.ok(result, 'Hover should not be null');
    const content = result.contents[0];
    const text = content instanceof vscode.MarkdownString ? content.value : String(content);
    assert.ok(text.includes('packageConfigs'), 'Hover content should mention "packageConfigs"');
  });

  test('returns null for unknown key', async () => {
    const doc = await createPnpmWorkspaceDocument('totally-unknown-key: value\n');
    const position = new vscode.Position(0, 5);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for unknown keys');
  });

  test('returns null for indented (nested) keys', async () => {
    const doc = await createPnpmWorkspaceDocument('catalog:\n  react: ^18.3.1\n');
    const position = new vscode.Position(1, 4);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for nested keys');
  });

  test('returns null for comment lines', async () => {
    const doc = await createPnpmWorkspaceDocument('# this is a comment\n');
    const position = new vscode.Position(0, 5);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for comment lines');
  });
});

// ─── Completion Provider ──────────────────────────────────────────────────────

suite('PnpmWorkspaceCompletionProvider', () => {
  const provider = new PnpmWorkspaceCompletionProvider();

  test('returns key completions on empty line', async () => {
    const doc = await createPnpmWorkspaceDocument('\n');
    const position = new vscode.Position(0, 0);
    const result = await provider.provideCompletionItems(doc, position);
    assert.ok(Array.isArray(result) && result.length > 0, 'Should return key completion items');
  });

  test('key completions include "packages"', async () => {
    const doc = await createPnpmWorkspaceDocument('pack\n');
    const position = new vscode.Position(0, 4);
    const result = (await provider.provideCompletionItems(doc, position)) as vscode.CompletionItem[];
    const labels = result.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label
    );
    assert.ok(labels.includes('packages'), 'Completions should include "packages"');
  });

  test('key completions include camelCase "nodeLinker"', async () => {
    const doc = await createPnpmWorkspaceDocument('node\n');
    const position = new vscode.Position(0, 4);
    const result = (await provider.provideCompletionItems(doc, position)) as vscode.CompletionItem[];
    const labels = result.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label
    );
    assert.ok(labels.includes('nodeLinker'), 'Completions should include "nodeLinker"');
  });

  test('key completions include "allowBuilds"', async () => {
    const doc = await createPnpmWorkspaceDocument('allow\n');
    const position = new vscode.Position(0, 5);
    const result = (await provider.provideCompletionItems(doc, position)) as vscode.CompletionItem[];
    const labels = result.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label
    );
    assert.ok(labels.includes('allowBuilds'), 'Completions should include "allowBuilds"');
  });

  test('returns value completions after "nodeLinker:"', async () => {
    const doc = await createPnpmWorkspaceDocument('nodeLinker:\n');
    const position = new vscode.Position(0, 11);
    const result = await provider.provideCompletionItems(doc, position);
    assert.ok(Array.isArray(result) && result.length > 0, 'Should return value completions');
  });

  test('returns null for indented (nested) lines', async () => {
    const doc = await createPnpmWorkspaceDocument('catalog:\n  rea\n');
    const position = new vscode.Position(1, 5);
    const result = await provider.provideCompletionItems(doc, position);
    assert.strictEqual(result, null, 'Should return null for indented (nested) lines');
  });
});

// ─── Diagnostics Provider ─────────────────────────────────────────────────────

suite('PnpmWorkspaceDiagnosticsProvider', () => {
  let provider: PnpmWorkspaceDiagnosticsProvider;

  setup(() => {
    provider = new PnpmWorkspaceDiagnosticsProvider();
  });

  teardown(() => {
    provider.dispose();
  });

  test('no diagnostics for valid top-level keys', async () => {
    const doc = await createPnpmWorkspaceDocument(
      'packages:\n  - "apps/*"\nnodeLinker: isolated\nallowBuilds:\n  esbuild: true\n'
    );
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should produce no diagnostics for valid entries');
  });

  test('warning + migration hint for kebab-case "node-linker"', async () => {
    const doc = await createPnpmWorkspaceDocument('node-linker: isolated\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for old kebab-case key');
    assert.ok(
      diags[0].message.includes('nodeLinker'),
      'Diagnostic should suggest the camelCase replacement "nodeLinker"'
    );
  });

  test('warning + allowBuilds hint for "onlyBuiltDependencies"', async () => {
    const doc = await createPnpmWorkspaceDocument('onlyBuiltDependencies:\n  - esbuild\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for consolidated key');
    assert.ok(
      diags[0].message.includes('allowBuilds'),
      'Diagnostic should suggest the new "allowBuilds" key'
    );
  });

  test('warning for truly unknown key', async () => {
    const doc = await createPnpmWorkspaceDocument('totally-unknown-key: value\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for unknown key');
    assert.ok(diags[0].message.includes('Unknown'), 'Diagnostic should mention "Unknown"');
  });

  test('warning for invalid enum value', async () => {
    const doc = await createPnpmWorkspaceDocument('nodeLinker: invalid-value\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for invalid value');
    assert.ok(
      diags[0].message.includes('Invalid value'),
      'Diagnostic should mention "Invalid value"'
    );
  });

  test('no diagnostics for nested keys (e.g. catalog entries)', async () => {
    const doc = await createPnpmWorkspaceDocument(
      'catalog:\n  react: ^18.3.1\n  react-dom: ^18.3.1\n'
    );
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should skip nested (indented) lines');
  });

  test('clearDiagnostics removes all diagnostics', async () => {
    const doc = await createPnpmWorkspaceDocument('totally-unknown-key: value\n');
    provider.updateDiagnostics(doc);
    assert.ok(provider.getDiagnostics(doc).length > 0, 'Should have diagnostics before clear');
    provider.clearDiagnostics(doc);
    assert.strictEqual(provider.getDiagnostics(doc).length, 0, 'Should have no diagnostics after clear');
  });
});

suite('pnpm workspace setting lifecycle', () => {
  test('distinguishes a removal, a live deprecated option, and a global-only option', async () => {
    const doc = await createPnpmWorkspaceDocument([
      'managePackageManagerVersions: true',
      'enableGlobalVirtualStore: true',
      'stateDir: ./state',
      'allowUnusedPatches: true',
    ].join('\n'));
    const provider = new PnpmWorkspaceDiagnosticsProvider();
    try {
      provider.updateDiagnostics(doc);
      const result = provider.getDiagnostics(doc);
      assert.strictEqual(result.length, 3);
      assert.strictEqual(result[0].severity, vscode.DiagnosticSeverity.Warning);
      assert.match(result[0].message, /removed in pnpm v11.*pmOnFail/);
      assert.strictEqual(result[1].severity, vscode.DiagnosticSeverity.Hint);
      assert.match(result[1].message, /deprecated.*Still read by pnpm 12.*virtualStoreType/);
      assert.match(result[2].message, /ignored in a project workspace file.*global config.yaml/);
    } finally {
      provider.dispose();
    }
  });

  test('shows version-specific hints for removed and new keys', async () => {
    const doc = await createPnpmWorkspaceDocument('useNodeVersion: 24.0.0\nversioning:\n  publishedPrivatePackages: []\n');
    const hover = new PnpmWorkspaceHoverProvider();
    const removed = (await hover.provideHover(doc, new vscode.Position(0, 3)))?.contents[0];
    const added = (await hover.provideHover(doc, new vscode.Position(2, 5)))?.contents[0];
    assert.ok(removed instanceof vscode.MarkdownString);
    assert.ok(added instanceof vscode.MarkdownString);
    assert.match(removed.value, /Removed in pnpm v11/);
    assert.match(added.value, /12\.28\.0/);
  });
});
