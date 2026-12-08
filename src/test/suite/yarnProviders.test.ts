import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { YarnrcCompletionProvider, YarnrcDiagnosticsProvider, YarnrcHoverProvider } from '../../yarnProviders';

async function openYarnrc(content: string): Promise<vscode.TextDocument> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yarnrc-test-'));
  const file = path.join(directory, '.yarnrc.yml');
  fs.writeFileSync(file, content, 'utf8');
  return vscode.workspace.openTextDocument(vscode.Uri.file(file));
}

suite('Yarn 4.19 configuration', () => {
  test('suggests supported settings and values but not legacy names', async () => {
    const doc = await openYarnrc('\nnodePackageMapType: \n');
    const provider = new YarnrcCompletionProvider();
    const items = await provider.provideCompletionItems(doc, new vscode.Position(0, 0));
    assert.ok(Array.isArray(items));
    const keys = items.map(({ label }) => label);
    for (const key of ['catalog', 'pnpmStoreFolder', 'enableCacheClean']) {
      assert.ok(keys.includes(key), 'Missing setting: ' + key);
    }
    for (const key of ['pnpStoreFolder', 'initVersion', 'pnpDataPath', 'scriptShell']) {
      assert.ok(!keys.includes(key), 'Suggested legacy setting: ' + key);
    }
    const values = await provider.provideCompletionItems(doc, new vscode.Position(1, 20));
    assert.ok(Array.isArray(values));
    assert.deepStrictEqual(values.map(({ label }) => label), ['standard', 'loose']);
  });

  test('distinguishes removed and unsupported options and shows a replacement', async () => {
    const doc = await openYarnrc('initLicense: MIT\npnpStoreFolder: .cache\npnpmStoreFolder: .cache\n');
    const hover = await new YarnrcHoverProvider().provideHover(doc, new vscode.Position(0, 2));
    const body = hover?.contents[0];
    assert.ok(body instanceof vscode.MarkdownString);
    assert.match(body.value, /Removed in Yarn 3\.0\.0/);
    assert.match(body.value, /initFields\.license/);

    const diagnostics = new YarnrcDiagnosticsProvider();
    try {
      diagnostics.updateDiagnostics(doc);
      const result = diagnostics.getDiagnostics(doc);
      assert.strictEqual(result.length, 2);
      assert.ok(result.some(d => d.message.includes('Removed in Yarn 3.0.0')));
      assert.ok(result.some(d => d.message.includes('Unsupported in .yarnrc.yml') && d.message.includes('pnpmStoreFolder')));
    } finally {
      diagnostics.dispose();
    }
  });

  test('documents and completes the per-scope release-age option', async () => {
    const doc = await openYarnrc('npmScopes:\n  acme:\n    npmMin\n    npmMinimalAgeGate: 2d\ncatalog:\n  npmMinimalAgeGate: ^1\n');
    const completion = await new YarnrcCompletionProvider().provideCompletionItems(doc, new vscode.Position(2, 10));
    assert.ok(Array.isArray(completion));
    assert.deepStrictEqual(completion.map(({ label }) => label), ['npmMinimalAgeGate']);
    const provider = new YarnrcHoverProvider();
    const result = await provider.provideHover(doc, new vscode.Position(3, 8));
    const body = result?.contents[0];
    assert.ok(body instanceof vscode.MarkdownString);
    assert.match(body.value, /1d/);
    assert.strictEqual(await provider.provideHover(doc, new vscode.Position(5, 8)), null);
  });
  test('completes and documents auth settings under registry URLs', async () => {
    const doc = await openYarnrc([
      'npmRegistries: # Registry-specific credentials',
      '  "//registry.example.test":',
      '    npmAuth',
      '    npmAuthToken: placeholder',
      '  https://another.example.test/npm/:',
      '    npmAlways',
      '    npmAlwaysAuth: true',
      'catalog:',
      '  npmAuthToken: ^1',
    ].join('\n'));
    const completion = new YarnrcCompletionProvider();
    const first = await completion.provideCompletionItems(doc, new vscode.Position(2, 11));
    assert.ok(Array.isArray(first));
    assert.deepStrictEqual(first.map(({ label }) => label).sort(), ['npmAuthIdent', 'npmAuthToken']);
    const second = await completion.provideCompletionItems(doc, new vscode.Position(5, 13));
    assert.ok(Array.isArray(second));
    assert.deepStrictEqual(second.map(({ label }) => label), ['npmAlwaysAuth']);
    const all = await completion.provideCompletionItems(doc, new vscode.Position(2, 4));
    assert.ok(Array.isArray(all));
    assert.deepStrictEqual(all.map(({ label }) => label).sort(), ['npmAlwaysAuth', 'npmAuthIdent', 'npmAuthToken']);

    const hover = new YarnrcHoverProvider();
    for (const [line, key] of [[3, 'npmAuthToken'], [6, 'npmAlwaysAuth']] as const) {
      const result = await hover.provideHover(doc, new vscode.Position(line, 7));
      const body = result?.contents[0];
      assert.ok(body instanceof vscode.MarkdownString);
      assert.ok(body.value.includes(key));
    }
    assert.strictEqual(await hover.provideHover(doc, new vscode.Position(8, 5)), null);
  });

});
