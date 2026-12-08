import * as assert from 'assert';
import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { NpmrcHoverProvider, NpmrcCompletionProvider, NpmrcDiagnosticsProvider } from '../../providers';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Create a temporary .npmrc file with the given content and open it as a
 * VS Code TextDocument.
 */
async function createNpmrcDocument(content: string): Promise<vscode.TextDocument> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npmrc-test-'));
  const filePath = path.join(tmpDir, '.npmrc');
  fs.writeFileSync(filePath, content, 'utf8');
  const uri = vscode.Uri.file(filePath);
  return vscode.workspace.openTextDocument(uri);
}

suite('npm min-release-age', () => {
  test('completes, documents, and accepts the npm option', async () => {
    const prefix = await createNpmrcDocument('min-release-\n');
    const completion = new NpmrcCompletionProvider();
    const items = await completion.provideCompletionItems(
      prefix, new vscode.Position(0, 'min-release-'.length)
    );
    assert.ok(Array.isArray(items) && items.some(({ label }) =>
      (typeof label === 'string' ? label : label.label) === 'min-release-age'
    ), 'Should complete min-release-age');

    const doc = await createNpmrcDocument('min-release-age=7\n');
    const hover = await new NpmrcHoverProvider().provideHover(doc, new vscode.Position(0, 5));
    const content = hover?.contents[0];
    assert.ok(content instanceof vscode.MarkdownString);
    assert.match(content.value, /number of days/);
    assert.match(content.value, /11\.10\.0/);

    const diagnostics = new NpmrcDiagnosticsProvider();
    try {
      diagnostics.updateDiagnostics(doc);
      assert.strictEqual(diagnostics.getDiagnostics(doc).length, 0);
    } finally {
      diagnostics.dispose();
    }
  });
});

suite('npm legacy option status', () => {
  test('distinguishes removed npm 12 settings from deprecated but supported npm 12 settings', async () => {
    const doc = await createNpmrcDocument('shrinkwrap=true\nproduction=true\ngroup=1000\nalways-auth=true\nignore-prepublish=true\npackage-lock=true\n');
    const provider = new NpmrcDiagnosticsProvider();
    try {
      provider.updateDiagnostics(doc);
      const diagnostics = provider.getDiagnostics(doc);
      assert.strictEqual(diagnostics.length, 5);
      assert.strictEqual(diagnostics[0].severity, vscode.DiagnosticSeverity.Warning);
      assert.match(diagnostics[0].message, /removed in npm v12/);
      assert.strictEqual(diagnostics[1].severity, vscode.DiagnosticSeverity.Hint);
      assert.match(diagnostics[1].message, /deprecated/);
      assert.match(diagnostics[2].message, /removed in npm v7/);
      assert.match(diagnostics[3].message, /removed in npm v7\.12\.0/);
      assert.match(diagnostics[4].message, /removed in npm v7\.7\.0/);
    } finally {
      provider.dispose();
    }

    const hover = await new NpmrcHoverProvider().provideHover(doc, new vscode.Position(0, 1));
    const content = hover?.contents[0];
    assert.ok(content instanceof vscode.MarkdownString);
    assert.match(content.value, /Removed in npm v12/);
    assert.match(content.value, /through npm 11/);
    assert.match(content.value, /package-lock/);

    const completionDoc = await createNpmrcDocument('shrink\nprod\n');
    const completion = new NpmrcCompletionProvider();
    const removed = await completion.provideCompletionItems(completionDoc, new vscode.Position(0, 6));
    const deprecated = await completion.provideCompletionItems(completionDoc, new vscode.Position(1, 4));
    assert.ok(Array.isArray(removed) && Array.isArray(deprecated));
    assert.match(removed.find(({ label }) => label === 'shrinkwrap')?.detail ?? '', /removed in npm v12/);
    assert.match(deprecated.find(({ label }) => label === 'production')?.detail ?? '', /deprecated/);
  });
});

suite('pnpm .npmrc migration', () => {
  test('warns on moved keys for pnpm 12 without flagging registry, auth or TLS settings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm-migration-test-'));
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages: []\n');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ packageManager: 'pnpm@12.27.0' }));
    const file = path.join(dir, '.npmrc');
    fs.writeFileSync(file, 'store-dir=.store\nstate-dir=.state\nregistry=https://registry.npmjs.org/\nstrict-ssl=true\n//registry.npmjs.org/:_authToken=\x24{TOKEN}\n');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const provider = new NpmrcDiagnosticsProvider();
    try {
      provider.updateDiagnostics(doc);
      const diagnostics = provider.getDiagnostics(doc);
      assert.strictEqual(diagnostics.length, 2);
      assert.strictEqual(diagnostics[0].severity, vscode.DiagnosticSeverity.Warning);
      assert.match(diagnostics[0].message, /pnpm 11\+ no longer reads.*storeDir.*pnpm-workspace.yaml/);
      assert.match(diagnostics[1].message, /stateDir.*global config.yaml/);
    } finally {
      provider.dispose();
    }

    const hover = await new NpmrcHoverProvider().provideHover(doc, new vscode.Position(0, 3));
    const content = hover?.contents[0];
    assert.ok(content instanceof vscode.MarkdownString);
    assert.match(content.value, /storeDir.*pnpm-workspace.yaml/);

    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.28.2' }));
    const legacyHover = await new NpmrcHoverProvider().provideHover(doc, new vscode.Position(0, 3));
    assert.ok(!legacyHover?.contents.some((item) =>
      item instanceof vscode.MarkdownString && item.value.includes('no longer reads')
    ));
  });
});

suite('npm config coverage', () => {
  test('recognizes npm 11 and npm 12 settings without suggesting CLI-only patch flags', async () => {
    const provider = new NpmrcCompletionProvider();
    const doc = await createNpmrcDocument('\n');
    const items = await provider.provideCompletionItems(doc, new vscode.Position(0, 0));
    assert.ok(Array.isArray(items));
    const byKey = new Map(items.map((item) => [item.label, item]));
    for (const key of ['allow-git', 'strict-allow-scripts', 'strict-npmrc', 'patches-dir']) {
      assert.ok(byKey.has(key), 'Missing completion for ' + key);
    }
    for (const key of ['allow-unused-patches', 'ignore-patch-failures']) {
      assert.ok(!byKey.has(key), 'Should not suggest CLI-only option ' + key);
    }
    assert.match(byKey.get('allow-git')?.detail ?? '', /all \(npm 11\); none \(npm 12\)/);
    const docs = byKey.get('strict-npmrc')?.documentation;
    assert.ok(docs instanceof vscode.MarkdownString);
    assert.match(docs.value, /\/cli\/v12\/using-npm\/config#strict-npmrc/);
  });

  test('documents repeated npm entries and offers their enum values', async () => {
    const doc = await createNpmrcDocument('omit[]=optional\n');
    const hover = await new NpmrcHoverProvider().provideHover(doc, new vscode.Position(0, 5));
    const contents = hover?.contents[0];
    assert.ok(contents instanceof vscode.MarkdownString);
    assert.match(contents.value, /omit\[\]=value/);

    const items = await new NpmrcCompletionProvider().provideCompletionItems(
      doc, new vscode.Position(0, 'omit[]='.length)
    );
    assert.ok(Array.isArray(items));
    assert.ok(items.some((item) => item.label === 'optional'));
  });

  test('accepts repeated npm lists but still warns on unknown or scalar array keys', async () => {
    const doc = await createNpmrcDocument([
      'min-release-age-exclude[]=@myorg/*',
      'min-release-age-exclude[]=my-internal-pkg',
      'omit[]=optional',
      'include[]=dev',
      'allow-git=root',
      'strict-npmrc=true',
      'totally-unknown[]=value',
      'save[]=true',
    ].join('\n'));
    const provider = new NpmrcDiagnosticsProvider();
    try {
      provider.updateDiagnostics(doc);
      const messages = provider.getDiagnostics(doc).map(({ message }) => message);
      assert.strictEqual(messages.length, 2);
      assert.match(messages[0], /totally-unknown\[\]/);
      assert.match(messages[1], /save\[\]/);
    } finally {
      provider.dispose();
    }
  });
});

// ─── Hover Provider ───────────────────────────────────────────────────────────

suite('NpmrcHoverProvider', () => {
  const provider = new NpmrcHoverProvider();

  test('returns null for comment lines', async () => {
    const doc = await createNpmrcDocument('# this is a comment\n');
    const position = new vscode.Position(0, 5);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for comment lines');
  });

  test('returns null for blank lines', async () => {
    const doc = await createNpmrcDocument('\n');
    const position = new vscode.Position(0, 0);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for blank lines');
  });

  test('returns null when no "=" found', async () => {
    const doc = await createNpmrcDocument('registry\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null when no "=" found');
  });

  test('returns null when cursor is after "="', async () => {
    const doc = await createNpmrcDocument('registry=https://registry.npmjs.org/\n');
    // Position after the `=`
    const position = new vscode.Position(0, 10);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null when cursor is after "="');
  });

  test('returns Hover for a known npm key', async () => {
    const doc = await createNpmrcDocument('registry=https://registry.npmjs.org/\n');
    // Position on the key "registry"
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position);
    assert.ok(result instanceof vscode.Hover, 'Should return a Hover instance');
  });

  test('hover content contains the key name', async () => {
    const doc = await createNpmrcDocument('registry=https://registry.npmjs.org/\n');
    const position = new vscode.Position(0, 3);
    const result = provider.provideHover(doc, position) as vscode.Hover;
    assert.ok(result, 'Hover should not be null');
    const content = result.contents[0];
    const text = content instanceof vscode.MarkdownString ? content.value : String(content);
    assert.ok(text.includes('registry'), 'Hover content should mention the key name');
  });

  test('returns null for an unknown key', async () => {
    const doc = await createNpmrcDocument('totally-unknown-key=value\n');
    const position = new vscode.Position(0, 5);
    const result = provider.provideHover(doc, position);
    assert.strictEqual(result, null, 'Should return null for unknown keys');
  });
});

// ─── Completion Provider ──────────────────────────────────────────────────────

suite('NpmrcCompletionProvider', () => {
  const provider = new NpmrcCompletionProvider();

  test('returns null for comment lines', async () => {
    const doc = await createNpmrcDocument('# comment\n');
    const position = new vscode.Position(0, 3);
    const result = await provider.provideCompletionItems(doc, position);
    assert.strictEqual(result, null, 'Should return null for comment lines');
  });

  test('returns key completions on an empty line', async () => {
    const doc = await createNpmrcDocument('\n');
    const position = new vscode.Position(0, 0);
    const result = await provider.provideCompletionItems(doc, position);
    assert.ok(Array.isArray(result) && result.length > 0, 'Should return key completion items');
  });

  test('key completions are CompletionItem instances', async () => {
    const doc = await createNpmrcDocument('reg\n');
    const position = new vscode.Position(0, 3);
    const result = await provider.provideCompletionItems(doc, position);
    assert.ok(Array.isArray(result) && result.length > 0, 'Should return completions for prefix "reg"');
    assert.ok(
      result!.every((item) => item instanceof vscode.CompletionItem),
      'All items should be CompletionItem instances'
    );
  });

  test('key completions include "registry"', async () => {
    const doc = await createNpmrcDocument('reg\n');
    const position = new vscode.Position(0, 3);
    const result = (await provider.provideCompletionItems(doc, position)) as vscode.CompletionItem[];
    const labels = result.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label
    );
    assert.ok(labels.includes('registry'), 'Completions should include "registry"');
  });

  test('returns value completions after "="', async () => {
    const doc = await createNpmrcDocument('loglevel=\n');
    // Position right after `=`
    const position = new vscode.Position(0, 9);
    const result = await provider.provideCompletionItems(doc, position);
    assert.ok(Array.isArray(result) && result.length > 0, 'Should return value completions for "loglevel"');
  });

  test('value completions are EnumMember kind', async () => {
    const doc = await createNpmrcDocument('loglevel=\n');
    const position = new vscode.Position(0, 9);
    const result = (await provider.provideCompletionItems(doc, position)) as vscode.CompletionItem[];
    assert.ok(
      result.every((item) => item.kind === vscode.CompletionItemKind.EnumMember),
      'Value completions should be EnumMember kind'
    );
  });

  test('returns null for value completions on a key with no valid values', async () => {
    const doc = await createNpmrcDocument('registry=\n');
    const position = new vscode.Position(0, 9);
    const result = await provider.provideCompletionItems(doc, position);
    assert.strictEqual(result, null, 'Should return null when key has no constrained valid values');
  });
});

// ─── Diagnostics Provider ─────────────────────────────────────────────────────

suite('NpmrcDiagnosticsProvider', () => {
  let provider: NpmrcDiagnosticsProvider;

  setup(() => {
    provider = new NpmrcDiagnosticsProvider();
  });

  teardown(() => {
    provider.dispose();
  });

  test('no diagnostics for a valid entry', async () => {
    const doc = await createNpmrcDocument('registry=https://registry.npmjs.org/\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should produce no diagnostics for a valid entry');
  });

  test('warning for missing "=" sign', async () => {
    const doc = await createNpmrcDocument('registry\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for missing "="');
    assert.ok(
      diags[0].message.includes('Missing'),
      'Diagnostic message should mention "Missing"'
    );
  });

  test('warning for unknown key', async () => {
    const doc = await createNpmrcDocument('totally-unknown-key=value\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for unknown key');
    assert.ok(
      diags[0].message.includes('Unknown'),
      'Diagnostic message should mention "Unknown"'
    );
  });

  test('warning for invalid value', async () => {
    const doc = await createNpmrcDocument('loglevel=invalid-value\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.ok(diags.length > 0, 'Should produce a diagnostic for invalid value');
    assert.ok(
      diags[0].message.includes('Invalid value'),
      'Diagnostic message should mention "Invalid value"'
    );
  });

  test('no diagnostics for comment lines', async () => {
    const doc = await createNpmrcDocument('# this is a comment\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should produce no diagnostics for comment lines');
  });

  test('no diagnostics for scoped registry entries', async () => {
    const doc = await createNpmrcDocument('@scope:registry=https://registry.example.com/\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should skip scoped registry entries');
  });

  test('no diagnostics for auth token entries', async () => {
    const doc = await createNpmrcDocument('//registry.example.com/:_authToken=abc123\n');
    provider.updateDiagnostics(doc);
    const diags = provider.getDiagnostics(doc);
    assert.strictEqual(diags.length, 0, 'Should skip auth token entries starting with "//"');
  });

  test('clearDiagnostics removes all diagnostics', async () => {
    const doc = await createNpmrcDocument('totally-unknown-key=value\n');
    provider.updateDiagnostics(doc);
    assert.ok(provider.getDiagnostics(doc).length > 0, 'Should have diagnostics before clear');
    provider.clearDiagnostics(doc);
    assert.strictEqual(provider.getDiagnostics(doc).length, 0, 'Should have no diagnostics after clear');
  });
});
