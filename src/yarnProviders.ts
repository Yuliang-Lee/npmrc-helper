import * as vscode from 'vscode';
import { YarnConfigEntry, yarnConfigMap, yarnConfigs } from './yarnData';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const npmRegistryOptions = ['npmAlwaysAuth', 'npmAuthIdent', 'npmAuthToken'];
const npmScopeOptions = [
  ...npmRegistryOptions,
  'npmRegistryServer', 'npmPublishRegistry', 'npmAuditRegistry', 'npmMinimalAgeGate',
];

/** Recognize the child keys of a scope or registry block, not arbitrary YAML maps. */
function npmNestedOptions(document: vscode.TextDocument, line: number, indent: number): readonly string[] | undefined {
  if (!indent) { return undefined; }
  let sawEntry = false;
  for (let i = line - 1; i >= 0; i--) {
    const text = document.lineAt(i).text;
    if (/^\s*(?:#.*)?$/.test(text)) { continue; }
    const previousIndent = text.search(/\S/);
    if (previousIndent >= indent) { continue; }
    if (sawEntry) {
      if (previousIndent !== 0) { return undefined; }
      const root = /^(["']?)(npmScopes|npmRegistries)\1\s*:\s*(?:#.*)?$/.exec(text);
      return root?.[2] === 'npmScopes' ? npmScopeOptions
        : root?.[2] === 'npmRegistries' ? npmRegistryOptions : undefined;
    }
    // Registry names can be quoted or unquoted and may contain a URL scheme.
    if (!previousIndent || !/^ +(?:"[^"]+"|'[^']+'|[^#\s]+)\s*:\s*(?:#.*)?$/.test(text)) { return undefined; }
    sawEntry = true;
    indent = previousIndent;
  }
  return undefined;
}

function entryFor(document: vscode.TextDocument, line: number, key: string, indent: number): YarnConfigEntry | undefined {
  if (indent === 0 || npmNestedOptions(document, line, indent)?.includes(key)) {
    return yarnConfigMap.get(key);
  }
  return undefined;
}

function lifecycleLabel(entry: YarnConfigEntry): string | undefined {
  if (entry.legacyStatus === 'removed') {
    return entry.removedIn ? `Removed in Yarn ${entry.removedIn}` : 'Removed in current Yarn';
  }
  if (entry.legacyStatus === 'unsupported') { return 'Unsupported in .yarnrc.yml'; }
  return entry.deprecated ? 'Deprecated' : undefined;
}

function buildYarnMarkdown(entry: YarnConfigEntry): vscode.MarkdownString {
  const md = new vscode.MarkdownString('', true);
  md.isTrusted = true;
  md.supportThemeIcons = true;

  md.appendMarkdown(`### \`${entry.key}\`\n\n`);

  const lifecycle = lifecycleLabel(entry);
  if (lifecycle) {
    md.appendMarkdown(`> ⚠️ **${lifecycle}**\n\n`);
  }
  if (entry.replacement) {
    md.appendMarkdown(`Use \`${entry.replacement}\` instead.\n\n`);
  }

  // Badge
  md.appendMarkdown(`$(package) **yarn berry** (.yarnrc.yml)\n\n`);

  // Meta table
  md.appendMarkdown(`| | |\n|---|---|\n`);
  md.appendMarkdown(`| **Type** | \`${entry.type}\` |\n`);
  md.appendMarkdown(`| **Default** | \`${entry.default}\` |\n`);
  if (entry.npmEquivalent) {
    md.appendMarkdown(`| **npm equivalent** | \`${entry.npmEquivalent}\` |\n`);
  }
  if (entry.validValues?.length) {
    const vals = entry.validValues.map((v) => `\`${v}\``).join(', ');
    md.appendMarkdown(`| **Allowed values** | ${vals} |\n`);
  }
  md.appendMarkdown('\n');

  md.appendMarkdown(entry.description);

  md.appendMarkdown(
    `\n\n---\n[📖 Yarn docs](${entry.docsUrl ?? `https://yarnpkg.com/configuration/yarnrc#${entry.key}`})`
  );

  return md;
}

// ─── Hover Provider ───────────────────────────────────────────────────────────

export class YarnrcHoverProvider implements vscode.HoverProvider {
  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.Hover> {
    const line = document.lineAt(position).text;

    // Skip comments and blank lines
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) { return null; }

    // Parse key (everything before `:` for YAML)
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) { return null; }
    if (position.character > colonIndex) { return null; }

    const rawKey = line.substring(0, colonIndex).trim();
    const entry = entryFor(document, position.line, rawKey, line.search(/\S/));
    if (!entry) { return null; }

    const keyStart = line.search(/\S/);
    const keyRange = new vscode.Range(position.line, keyStart, position.line, colonIndex);

    return new vscode.Hover(buildYarnMarkdown(entry), keyRange);
  }
}

// ─── Completion Provider ──────────────────────────────────────────────────────

export class YarnrcCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.CompletionItem[] | vscode.CompletionList> {
    const line = document.lineAt(position).text;

    if (/^\s*#/.test(line)) { return null; }

    const colonIndex = line.indexOf(':');
    const textBeforeCursor = line.substring(0, position.character);
    const indent = line.match(/^ */)?.[0].length ?? 0;
    const nestedOptions = npmNestedOptions(document, position.line, indent);
    if (indent && !nestedOptions) { return null; }

    // Value completion: after `key: ` and we have valid values
    if (colonIndex !== -1 && position.character > colonIndex) {
      const rawKey = line.substring(0, colonIndex).trim();
      const entry = entryFor(document, position.line, rawKey, indent);
      if (!entry?.validValues?.length) { return null; }

      return entry.validValues.map((val) => {
        const item = new vscode.CompletionItem(val, vscode.CompletionItemKind.EnumMember);
        item.detail = `${rawKey} value`;
        item.insertText = ` ${val}`;
        item.documentation = buildYarnMarkdown(entry);
        return item;
      });
    }

    // Key completion: top-level settings and known fields inside npmScopes or npmRegistries.

    const typedPrefix = textBeforeCursor.trimStart();

    return yarnConfigs
      .filter((entry) => !entry.legacyStatus && (!nestedOptions || nestedOptions.includes(entry.key)) && entry.key.startsWith(typedPrefix))
      .map((entry) => {
        const item = new vscode.CompletionItem(entry.key, vscode.CompletionItemKind.Property);
        item.detail = `Type: ${entry.type}  |  Default: ${entry.default}${entry.deprecated ? "  |  Deprecated" : ""}`;
        item.documentation = buildYarnMarkdown(entry);
        item.insertText = new vscode.SnippetString(`${entry.key}: \${1}`);
        item.sortText = entry.deprecated ? `zz_${entry.key}` : entry.key;
        if (entry.deprecated) {
          item.tags = [vscode.CompletionItemTag.Deprecated];
        }
        return item;
      });
  }
}

// ─── Diagnostics Provider ────────────────────────────────────────────────────

export class YarnrcDiagnosticsProvider {
  private readonly collection: vscode.DiagnosticCollection;

  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection('yarnrc');
  }

  dispose(): void {
    this.collection.dispose();
  }

  updateDiagnostics(document: vscode.TextDocument): void {
    if (!this.isYarnrcDocument(document)) { return; }

    const diagnostics: vscode.Diagnostic[] = [];

    for (let i = 0; i < document.lineCount; i++) {
      const line = document.lineAt(i);
      const text = line.text;

      // Skip blank lines, comments, continuation lines (list items / nested keys)
      if (/^\s*$/.test(text) || /^\s*#/.test(text) || /^\s+/.test(text)) { continue; }

      const colonIndex = text.indexOf(':');
      if (colonIndex === -1) { continue; }

      const rawKey = text.substring(0, colonIndex).trim();

      // Skip YAML indicators
      if (!rawKey || rawKey.startsWith('-')) { continue; }

      const entry = yarnConfigMap.get(rawKey);
      if (!entry) {
        const keyStart = text.search(/\S/);
        const range = new vscode.Range(i, keyStart, i, colonIndex);
        diagnostics.push(
          new vscode.Diagnostic(
            range,
            `Unknown Yarn Berry config key: "${rawKey}". See https://yarnpkg.com/configuration/yarnrc`,
            vscode.DiagnosticSeverity.Warning
          )
        );
        continue;
      }

      const lifecycle = lifecycleLabel(entry);
      if (lifecycle) {
        const keyStart = text.search(/\S/);
        const range = new vscode.Range(i, keyStart, i, colonIndex);
        const diag = new vscode.Diagnostic(
          range,
          `"${rawKey}": ${lifecycle}. ${entry.replacement ? `Use "${entry.replacement}" instead.` : entry.description}`,
          entry.legacyStatus ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Hint
        );
        if (entry.legacyStatus !== 'unsupported') { diag.tags = [vscode.DiagnosticTag.Deprecated]; }
        diagnostics.push(diag);
        if (entry.legacyStatus) { continue; }
      }

      // Enum value check for single-line assignments (`key: value`)
      const value = text.substring(colonIndex + 1).replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
      if (entry.validValues?.length && value.length > 0 && !value.startsWith('[') && !value.startsWith('{')) {
        if (!entry.validValues.includes(value)) {
          const valStart = colonIndex + 1 + text.substring(colonIndex + 1).search(/\S/);
          const range = new vscode.Range(i, valStart, i, text.length);
          diagnostics.push(
            new vscode.Diagnostic(
              range,
              `Invalid value "${value}" for "${rawKey}". Allowed: ${entry.validValues.join(', ')}`,
              vscode.DiagnosticSeverity.Warning
            )
          );
        }
      }
    }

    this.collection.set(document.uri, diagnostics);
  }

  getDiagnostics(document: vscode.TextDocument): readonly vscode.Diagnostic[] {
    return this.collection.get(document.uri) ?? [];
  }

  clearDiagnostics(document: vscode.TextDocument): void {
    this.collection.delete(document.uri);
  }

  private isYarnrcDocument(document: vscode.TextDocument): boolean {
    return (
      document.languageId === 'yarnrc' ||
      document.fileName.endsWith('.yarnrc.yml') ||
      document.fileName.endsWith('.yarnrc.yaml')
    );
  }
}
