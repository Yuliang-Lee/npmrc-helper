import * as vscode from 'vscode';
import {
  PnpmWorkspaceConfigEntry,
  pnpmWorkspaceConfigMap,
  pnpmWorkspaceConfigs,
  pnpmWorkspaceNestedConfigs,
  workspaceOnlyFieldKeys,
  deprecatedPnpmKeys,
} from './pnpmWorkspaceData';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a rich Markdown popup for a `pnpm-workspace.yaml` config entry.
 */
function buildPnpmWorkspaceMarkdown(entry: PnpmWorkspaceConfigEntry): vscode.MarkdownString {
  const md = new vscode.MarkdownString('', true);
  md.isTrusted = true;
  md.supportThemeIcons = true;

  md.appendMarkdown(`### \`${entry.key}\`\n\n`);

  if (entry.removedIn) {
    md.appendMarkdown(`> **Removed in pnpm v${entry.removedIn}**\n\n`);
  } else if (entry.workspaceIgnored) {
    md.appendMarkdown('> **Ignored in project workspace files**. Use the global configuration instead.\n\n');
  } else if (entry.deprecated) {
    md.appendMarkdown(`> ⚠️ **Deprecated**\n\n`);
  }

  md.appendMarkdown(`$(package) **pnpm** (pnpm-workspace.yaml)\n\n`);

  md.appendMarkdown(`| | |\n|---|---|\n`);
  md.appendMarkdown(`| **Type** | \`${entry.type}\` |\n`);
  md.appendMarkdown(`| **Default** | \`${entry.default}\` |\n`);
  md.appendMarkdown(`| **Category** | \`${entry.category}\` |\n`);
  if (entry.sinceVersion) {
    md.appendMarkdown(`| **Since** | pnpm v${entry.sinceVersion}+ |\n`);
  } else if (entry.since) {
    md.appendMarkdown(`| **Since** | pnpm v${entry.since}+ |\n`);
  }
  if (entry.validValues?.length) {
    const vals = entry.validValues.map((v) => `\`${v}\``).join(', ');
    md.appendMarkdown(`| **Allowed values** | ${vals} |\n`);
  }
  md.appendMarkdown('\n');

  md.appendMarkdown(entry.description);

  // Pick the appropriate docs URL.
  const docsUrl = entry.docsUrl ?? (workspaceOnlyFieldKeys.has(entry.key)
    ? `https://pnpm.io/pnpm-workspace_yaml#${entry.key.toLowerCase()}`
    : `https://pnpm.io/settings#${entry.key.toLowerCase()}`);

  md.appendMarkdown(`\n\n---\n[📖 Official docs](${docsUrl})`);

  return md;
}

/** Build the diagnostic message for an unknown / deprecated key. */
function buildUnknownKeyMessage(rawKey: string): string {
  const hint = deprecatedPnpmKeys[rawKey];
  if (hint) {
    const extra = hint.note ? ` ${hint.note}` : '';
    return `"${rawKey}" is no longer a valid pnpm-workspace.yaml key. Use "${hint.replacement}" instead.${extra}`;
  }
  return `Unknown pnpm-workspace.yaml key: "${rawKey}". See https://pnpm.io/pnpm-workspace_yaml or https://pnpm.io/settings`;
}

const nestedConfigMap = new Map(pnpmWorkspaceNestedConfigs.map((entry) => [entry.key, entry]));

function getIndent(line: string): number {
  return line.match(/^ */)?.[0].length ?? 0;
}

/** Resolve known YAML block mappings. Do not assume arbitrary maps and lists use these keys. */
function parentPath(document: vscode.TextDocument, line: number, indent: number): string | undefined {
  const parts: string[] = [];
  for (let i = line - 1; i >= 0 && indent > 0; i--) {
    const text = document.lineAt(i).text;
    if (/^\s*(?:#.*)?$/.test(text)) { continue; }
    const previousIndent = getIndent(text);
    if (previousIndent >= indent) { continue; }
    const parent = /^ *(['"]?)([\w-]+)\1\s*:\s*(?:#.*)?$/.exec(text);
    if (!parent) { return undefined; }
    parts.unshift(parent[2]);
    indent = previousIndent;
  }
  return parts.length > 0 && indent === 0 ? parts.join('.') : undefined;
}

function configAt(document: vscode.TextDocument, line: number, rawKey: string, indent: number): PnpmWorkspaceConfigEntry | undefined {
  if (!indent) { return pnpmWorkspaceConfigMap.get(rawKey); }
  const parent = parentPath(document, line, indent);
  return parent ? nestedConfigMap.get(`${parent}.${rawKey}`) : undefined;
}

// ─── Hover Provider ───────────────────────────────────────────────────────────

export class PnpmWorkspaceHoverProvider implements vscode.HoverProvider {
  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.Hover> {
    const line = document.lineAt(position).text;

    if (/^\s*#/.test(line) || /^\s*$/.test(line)) { return null; }

    const colonIndex = line.indexOf(':');
    if (colonIndex === -1 || position.character > colonIndex) { return null; }
    const indent = getIndent(line);
    const rawKey = line.substring(indent, colonIndex).trim().replace(/^(["'])(.*)\1$/, '$2');
    const entry = configAt(document, position.line, rawKey, indent);
    if (!entry) { return null; }

    const keyRange = new vscode.Range(position.line, indent, position.line, colonIndex);
    return new vscode.Hover(buildPnpmWorkspaceMarkdown(entry), keyRange);
  }
}

// ─── Completion Provider ──────────────────────────────────────────────────────

export class PnpmWorkspaceCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.CompletionItem[] | vscode.CompletionList> {
    const line = document.lineAt(position).text;

    if (/^\s*#/.test(line)) { return null; }

    const colonIndex = line.indexOf(':');
    const indent = getIndent(line);
    const textBeforeCursor = line.substring(0, position.character);

    // ── Value completion for known scalar options ──────────────
    if (colonIndex !== -1 && position.character > colonIndex) {
      const rawKey = line.substring(0, colonIndex).trim();
      const entry = configAt(document, position.line, rawKey, indent);
      if (entry?.removedIn || entry?.workspaceIgnored || !entry?.validValues?.length) { return null; }

      return entry.validValues.map((val) => {
        const item = new vscode.CompletionItem(val, vscode.CompletionItemKind.EnumMember);
        item.detail = `${rawKey} value`;
        item.insertText = ` ${val}`;
        item.documentation = buildPnpmWorkspaceMarkdown(entry);
        return item;
      });
    }

    const parent = indent ? parentPath(document, position.line, indent) : undefined;
    if (indent && !parent) { return null; }

    const typedPrefix = textBeforeCursor.trimStart();
    const entries = parent
      ? pnpmWorkspaceNestedConfigs.filter((entry) => entry.key.substring(0, entry.key.lastIndexOf('.')) === parent)
      : pnpmWorkspaceConfigs;
    if (!entries.length) { return null; }

    return entries
      .map((entry) => ({ entry, key: parent ? entry.key.slice(parent.length + 1) : entry.key }))
      .filter(({ key }) => key.startsWith(typedPrefix))
      .map(({ entry, key }) => {
        const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);

        const badges: string[] = [];
        if (entry.removedIn) { badges.push(`removed in v${entry.removedIn}`); }
        else if (entry.workspaceIgnored) { badges.push('ignored in project workspace'); }
        else if (entry.deprecated) { badges.push('deprecated'); }
        if (entry.sinceVersion) { badges.push(`since v${entry.sinceVersion}`); }
        else if (entry.since) { badges.push(`since v${entry.since}`); }

        item.detail = [
          `[pnpm]`,
          `Type: ${entry.type}`,
          `Default: ${entry.default}`,
          ...badges,
        ].join('  |  ');

        item.documentation = buildPnpmWorkspaceMarkdown(entry);
        item.insertText = new vscode.SnippetString(`${key}: \${1}`);
        item.sortText = entry.removedIn || entry.workspaceIgnored || entry.deprecated ? `zz_${entry.key}` : entry.key;

        if (entry.removedIn || entry.deprecated) {
          item.tags = [vscode.CompletionItemTag.Deprecated];
        }

        return item;
      });
  }
}

// ─── Diagnostics Provider ────────────────────────────────────────────────────

export class PnpmWorkspaceDiagnosticsProvider {
  private readonly collection: vscode.DiagnosticCollection;

  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection('pnpm-workspace');
  }

  dispose(): void {
    this.collection.clear();
    this.collection.dispose();
  }

  updateDiagnostics(document: vscode.TextDocument): void {
    if (!this.isPnpmWorkspaceDocument(document)) { return; }

    const diagnostics: vscode.Diagnostic[] = [];

    for (let i = 0; i < document.lineCount; i++) {
      const line = document.lineAt(i);
      const text = line.text;

      if (/^\s*$/.test(text) || /^\s*#/.test(text)) { continue; }
      const indent = getIndent(text);

      const colonIndex = text.indexOf(':');
      if (colonIndex === -1) { continue; }

      const rawKey = text.substring(0, colonIndex).trim();
      if (!rawKey || rawKey.startsWith('-')) { continue; }

      const entry = configAt(document, i, rawKey, indent);
      if (!entry) {
        // Unknown nested keys may be package names or other user-defined data.
        if (indent) { continue; }
        const range = new vscode.Range(i, 0, i, colonIndex);
        const severity = deprecatedPnpmKeys[rawKey]
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Warning;

        const diag = new vscode.Diagnostic(range, buildUnknownKeyMessage(rawKey), severity);
        if (deprecatedPnpmKeys[rawKey]) {
          diag.tags = [vscode.DiagnosticTag.Deprecated];
        }
        diagnostics.push(diag);
        continue;
      }

      if (entry.removedIn || entry.workspaceIgnored) {
        const range = new vscode.Range(i, indent, i, colonIndex);
        const status = entry.removedIn
          ? `was removed in pnpm v${entry.removedIn}`
          : 'is ignored in a project workspace file; use global config.yaml instead';
        const reason = entry.removedIn ? ` ${entry.description}` : '';
        const diagnostic = new vscode.Diagnostic(range, `"${rawKey}" ${status}.${reason}`, vscode.DiagnosticSeverity.Warning);
        if (entry.removedIn) { diagnostic.tags = [vscode.DiagnosticTag.Deprecated]; }
        diagnostics.push(diagnostic);
        continue;
      }

      if (entry.deprecated) {
        const range = new vscode.Range(i, 0, i, colonIndex);
        const firstLine = entry.description.split('\n')[0].replace(/\*\*/g, '');
        const diag = new vscode.Diagnostic(
          range,
          `"${rawKey}" is deprecated. ${firstLine}`,
          vscode.DiagnosticSeverity.Hint
        );
        diag.tags = [vscode.DiagnosticTag.Deprecated];
        diagnostics.push(diag);
      }

      // Validate enum values for supported scalar assignments only
      const value = text.substring(colonIndex + 1).replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
      if (entry.validValues?.length && value.length > 0 && !value.startsWith('[') && !value.startsWith('{')) {
        if (!entry.validValues.includes(value)) {
          const valStart = colonIndex + 1 + text.substring(colonIndex + 1).search(/\S/);
          const range = new vscode.Range(i, Math.max(valStart, colonIndex + 1), i, text.length);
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

  clearDiagnostics(document: vscode.TextDocument): void {
    this.collection.delete(document.uri);
  }

  getDiagnostics(document: vscode.TextDocument): readonly vscode.Diagnostic[] {
    return this.collection.get(document.uri) ?? [];
  }

  private isPnpmWorkspaceDocument(document: vscode.TextDocument): boolean {
    return (
      document.languageId === 'pnpm-workspace' ||
      /pnpm-workspace\.ya?ml$/.test(document.fileName)
    );
  }
}
