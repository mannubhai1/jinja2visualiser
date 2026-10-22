import * as vscode from 'vscode';
import { parseJinja, Node } from './parser';
import { detectOrphans, OrphanFinding } from './orphan-detector';

let currentPanel: vscode.WebviewPanel | undefined = undefined;

// Decoration type for highlighting block boundaries
const blockHighlightDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: 'rgba(100, 160, 255, 0.18)',
  isWholeLine: true,
});

const JINJA_EXTENSION_ID = 'wholroyd.jinja';
const SUGGEST_JINJA_DISMISSED_KEY = 'jinja2Visualizer.suggestJinjaDismissed';

/**
 * Suggest the optional Jinja syntax-highlighting extension without blocking.
 * The visualizer works without it (file-extension and content detection cover
 * the gap), so this is a one-time, dismissible recommendation — never a hard
 * dependency and never a silent install.
 */
function suggestJinjaExtension(context: vscode.ExtensionContext): void {
  // Already installed — nothing to suggest.
  if (vscode.extensions.getExtension(JINJA_EXTENSION_ID)) {
    return;
  }
  // User previously dismissed the suggestion.
  if (context.globalState.get<boolean>(SUGGEST_JINJA_DISMISSED_KEY)) {
    return;
  }

  const install = 'Install';
  const dismiss = "Don't show again";
  vscode.window.showInformationMessage(
    'Jinja2 Visualizer works best with the "Better Jinja" (wholroyd.jinja) extension for syntax highlighting. It is optional — the visualizer runs without it.',
    install,
    dismiss
  ).then(choice => {
    if (choice === install) {
      vscode.commands.executeCommand(
        'workbench.extensions.installExtension',
        JINJA_EXTENSION_ID
      );
    } else if (choice === dismiss) {
      context.globalState.update(SUGGEST_JINJA_DISMISSED_KEY, true);
    }
  });
}

export function activate(context: vscode.ExtensionContext) {
  suggestJinjaExtension(context);

  // Languages where Jinja2 templates are commonly used
  const SUPPORTED_LANGUAGES = new Set([
    'html',
    'jinja',
    'jinja-html',
    'yaml',
    'json',
    'toml',
    'ini',
    'properties',
    'shellscript',
    'dockerfile',
    'plaintext',
  ]);

  // Set context for icon visibility based on file content
  function updateJinjaContext(editor: vscode.TextEditor | undefined) {
    if (editor) {
      const langId = editor.document.languageId;
      const fileName = editor.document.fileName;
      const isJ2File = fileName.endsWith('.j2') || fileName.endsWith('.jinja2') || fileName.endsWith('.jinja');
      const isSupportedLang = SUPPORTED_LANGUAGES.has(langId);

      if (!isJ2File && !isSupportedLang) {
        vscode.commands.executeCommand('setContext', 'jinja2Visualizer.hasJinjaSyntax', false);
        return;
      }

      const hasJinja = /(?:#\s*)?\{%/.test(editor.document.getText());
      vscode.commands.executeCommand('setContext', 'jinja2Visualizer.hasJinjaSyntax', hasJinja);
    } else {
      vscode.commands.executeCommand('setContext', 'jinja2Visualizer.hasJinjaSyntax', false);
    }
  }

  // Check on activation and editor changes
  updateJinjaContext(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateJinjaContext),
    vscode.workspace.onDidChangeTextDocument(e => {
      if (vscode.window.activeTextEditor && e.document === vscode.window.activeTextEditor.document) {
        updateJinjaContext(vscode.window.activeTextEditor);
      }
    })
  );

  // Track disposables for message listener and change listener
  let messageListenerDisposable: vscode.Disposable | undefined;
  let changeListenerDisposable: vscode.Disposable | undefined;

  const disposable = vscode.commands.registerCommand(
    'jinja2Visualizer.open',
    () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showErrorMessage('No active editor');
        return;
      }

      const document = editor.document;
      const text = document.getText();
      const lines = text.split(/\r?\n/);
      const tree = parseJinja(text);

      // Reuse existing panel or create new one
      if (currentPanel) {
        currentPanel.reveal(vscode.ViewColumn.Beside);
      } else {
        currentPanel = vscode.window.createWebviewPanel(
          'jinja2IfElseVisualizer',
          'Jinja2 Visualizer',
          vscode.ViewColumn.Beside,
          { enableScripts: true }
        );

        currentPanel.onDidDispose(() => {
          currentPanel = undefined;
          messageListenerDisposable?.dispose();
          messageListenerDisposable = undefined;
          changeListenerDisposable?.dispose();
          changeListenerDisposable = undefined;
          editor.setDecorations(blockHighlightDecoration, []);
        });
      }

      const orphanFindings = detectOrphans(tree, lines);
      currentPanel.webview.html = getWebviewContent(tree, lines, orphanFindings);

      // Dispose previous listeners before attaching new ones (prevents accumulation)
      messageListenerDisposable?.dispose();
      changeListenerDisposable?.dispose();

      // Handle messages from webview
      messageListenerDisposable = currentPanel.webview.onDidReceiveMessage(
        message => {
          if (message.command === 'navigateToLine') {
            const line = message.line;
            const endLine = message.endLine ?? line;
            const lineCount = document.lineCount;

            // Fix #9: bounds check before accessing lines
            if (line < 0 || line >= lineCount || endLine < 0 || endLine >= lineCount) {
              return;
            }

            const lineText = document.lineAt(line).text;
            const startChar = Math.max(0, lineText.search(/\S/));
            const endChar = lineText.length;
            
            const range = new vscode.Range(line, startChar, line, endChar);
            editor.selection = new vscode.Selection(range.start, range.end);
            editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
            
            // Highlight the entire block boundary
            const blockRange = new vscode.Range(line, 0, endLine, document.lineAt(endLine).text.length);
            editor.setDecorations(blockHighlightDecoration, [blockRange]);
            
            vscode.window.showTextDocument(document, {
              viewColumn: editor.viewColumn,
              preserveFocus: false
            });
          } else if (message.command === 'export') {
            handleExport(tree);
          }
        }
      );

      // Auto-refresh on file changes
      changeListenerDisposable = vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document === document && currentPanel) {
          const updatedText = e.document.getText();
          const updatedLines = updatedText.split(/\r?\n/);
          const updatedTree = parseJinja(updatedText);
          const updatedFindings = detectOrphans(updatedTree, updatedLines);
          currentPanel.webview.html = getWebviewContent(updatedTree, updatedLines, updatedFindings);
        }
      });
    }
  );

  context.subscriptions.push(disposable);
}

function handleExport(tree: Node[]) {
  const cleanTree = cleanTreeForExport(tree);
  const json = JSON.stringify(cleanTree, null, 2);
  vscode.workspace.openTextDocument({ content: json, language: 'json' })
    .then(doc => vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside));
}

function cleanTreeForExport(nodes: Node[]): any[] {
  return nodes.map(node => ({
    type: node.type,
    line: node.line + 1,
    condition: node.condition,
    children: cleanTreeForExport(node.children)
  }));
}

// ------------------------------
// Webview HTML
// ------------------------------
function getWebviewContent(tree: Node[], _lines: string[], findings: OrphanFinding[]): string {
  const findingsHtml = renderFindings(findings);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    body { 
      font-family: monospace; 
      padding: 12px; 
      background-color: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }
    .export-buttons button {
      margin-left: 8px;
      padding: 4px 8px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 2px;
      cursor: pointer;
      font-size: 11px;
    }
    .export-buttons button:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .search-container {
      margin-bottom: 10px;
    }
    .search-container input {
      width: 100%;
      padding: 6px 10px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 3px;
      font-family: monospace;
      font-size: 12px;
      outline: none;
      box-sizing: border-box;
    }
    .search-container input:focus {
      border-color: var(--vscode-focusBorder);
    }
    .node-hidden {
      display: none;
    }
    ul { 
      list-style: none; 
      padding-left: 0; 
      margin: 4px 0;
    }
    li {
      position: relative;
      padding-left: 24px;
    }
    .depth-line {
      position: absolute;
      left: 8px;
      top: 0;
      bottom: 0;
      width: 2px;
      opacity: 0.3;
    }
    .depth-0 { background-color: var(--vscode-charts-blue, #4fc3f7); }
    .depth-1 { background-color: var(--vscode-charts-orange, #ffb74d); }
    .depth-2 { background-color: var(--vscode-charts-red, #e57373); }
    .depth-3 { background-color: var(--vscode-charts-green, #81c784); }
    .depth-4 { background-color: var(--vscode-charts-purple, #ba68c8); }
    .node-container {
      display: flex;
      align-items: center;
      margin: 2px 0;
      position: relative;
    }
    .expand-icon {
      cursor: pointer;
      user-select: none;
      margin-right: 6px;
      font-size: 14px;
      width: 16px;
      display: inline-block;
      color: var(--vscode-foreground);
    }
    .expand-icon:hover {
      opacity: 0.7;
    }

    .node-label {
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 3px;
      transition: background-color 0.2s;
      position: relative;
    }
    .node-label:hover {
      background-color: var(--vscode-list-hoverBackground);
    }
    .node-label.selected {
      background-color: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
      border-radius: 3px;
    }
    .if { color: var(--vscode-charts-blue, #4fc3f7); }
    .elif { color: var(--vscode-charts-orange, #ffb74d); }
    .else { color: var(--vscode-charts-red, #e57373); }
    .for { color: var(--vscode-charts-green, #81c784); }
    .findings-section {
      margin-bottom: 16px;
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
      border-radius: 4px;
      padding: 8px 12px;
    }
    .findings-header {
      display: flex;
      align-items: center;
      cursor: pointer;
      user-select: none;
      font-size: 12px;
      font-weight: bold;
    }
    .findings-header .count-badge {
      margin-left: 8px;
      padding: 1px 6px;
      border-radius: 8px;
      font-size: 11px;
      font-weight: normal;
    }
    .badge-error { background: rgba(241,76,76,0.25); color: var(--vscode-errorForeground, #f14c4c); }
    .badge-warning { background: rgba(255,152,0,0.25); color: var(--vscode-charts-orange, #ffb74d); }
    .badge-info { background: rgba(100,160,255,0.2); color: var(--vscode-charts-blue, #4fc3f7); }
    .badge-clean { background: rgba(76,175,80,0.2); color: var(--vscode-charts-green, #81c784); }
    .finding-item {
      padding: 4px 8px;
      margin: 4px 0;
      border-left: 3px solid;
      font-size: 11px;
      cursor: pointer;
      border-radius: 2px;
    }
    .finding-item:hover { background: var(--vscode-list-hoverBackground); }
    .finding-error { border-left-color: var(--vscode-errorForeground, #f14c4c); }
    .finding-warning { border-left-color: var(--vscode-charts-orange, #ffb74d); }
    .finding-info { border-left-color: var(--vscode-charts-blue, #4fc3f7); }
    .children {
      overflow: hidden;
      transition: max-height 0.3s ease;
    }
    .collapsed {
      max-height: 0;
    }
    .expanded {
      max-height: 10000px;
    }
  </style>
</head>
<body>
  <div class="header">
    <h3>Jinja2 Visualizer</h3>
    <div class="export-buttons">
      <button onclick="collapseAll()">Collapse All</button>
      <button onclick="expandAll()">Expand All</button>
    </div>
  </div>
  <div class="search-container">
    <input type="text" id="searchInput" placeholder="Filter conditions..." />
  </div>
  ${findingsHtml}
  ${renderTree(tree)}
  
  <script>
    const vscode = acquireVsCodeApi();

    function collapseAll() {
      document.querySelectorAll('.children').forEach(el => {
        el.classList.remove('expanded');
        el.classList.add('collapsed');
      });
      document.querySelectorAll('.expand-icon').forEach(el => {
        if (el.style.visibility !== 'hidden') {
          el.textContent = '▶';
        }
      });
    }

    function expandAll() {
      document.querySelectorAll('.children').forEach(el => {
        el.classList.remove('collapsed');
        el.classList.add('expanded');
      });
      document.querySelectorAll('.expand-icon').forEach(el => {
        if (el.style.visibility !== 'hidden') {
          el.textContent = '▼';
        }
      });
    }
    
    document.addEventListener('click', (e) => {
      const target = e.target;
      
      // Handle expand/collapse
      if (target.classList.contains('expand-icon')) {
        const container = target.closest('li');
        const children = container.querySelector(':scope > .children');
        if (children) {
          if (children.classList.contains('collapsed')) {
            children.classList.remove('collapsed');
            children.classList.add('expanded');
            target.textContent = '▼';
          } else {
            children.classList.remove('expanded');
            children.classList.add('collapsed');
            target.textContent = '▶';
          }
        }
      }
      
      // Handle navigation to line
      if (target.classList.contains('node-label') || target.classList.contains('finding-item')) {
        // Remove previous selection
        document.querySelectorAll('.node-label.selected').forEach(el => el.classList.remove('selected'));
        // Highlight selected node
        target.classList.add('selected');
        
        const line = parseInt(target.dataset.line);
        const endLine = parseInt(target.dataset.endline);
        if (!isNaN(line)) {
          vscode.postMessage({
            command: 'navigateToLine',
            line: line,
            endLine: !isNaN(endLine) ? endLine : line
          });
        }
      }
    });

    // Search/filter logic
    const searchInput = document.getElementById('searchInput');
    searchInput.addEventListener('input', (e) => {
      const query = e.target.value.toLowerCase().trim();
      const allItems = document.querySelectorAll('ul li');
      
      if (!query) {
        // Show everything
        allItems.forEach(item => item.classList.remove('node-hidden'));
        return;
      }
      
      // First hide all
      allItems.forEach(item => item.classList.add('node-hidden'));
      
      // Show matching nodes and their ancestors
      allItems.forEach(item => {
        const label = item.querySelector(':scope > .node-container > .node-label');
        if (label && label.textContent.toLowerCase().includes(query)) {
          // Show this node
          item.classList.remove('node-hidden');
          // Show all ancestors
          let parent = item.parentElement;
          while (parent) {
            if (parent.tagName === 'LI') {
              parent.classList.remove('node-hidden');
            }
            parent = parent.parentElement;
          }
          // Show all children too
          item.querySelectorAll('li').forEach(child => child.classList.remove('node-hidden'));
        }
      });
    });
  </script>
</body>
</html>`;
}

function renderFindings(findings: OrphanFinding[]): string {
  if (findings.length === 0) {
    return `<div class="findings-section">
      <div class="findings-header">&#x2705; Orphan Check <span class="count-badge badge-clean">Clean</span></div>
    </div>`;
  }
  const errors = findings.filter(f => f.severity === 'error').length;
  const warnings = findings.filter(f => f.severity === 'warning').length;
  const infos = findings.filter(f => f.severity === 'info').length;
  const items = findings.map(f => {
    const cls = f.severity === 'error' ? 'finding-error'
      : f.severity === 'warning' ? 'finding-warning' : 'finding-info';
    const icon = f.severity === 'error' ? '&#x274C;'
      : f.severity === 'warning' ? '&#x26A0;' : '&#x2139;';
    return `<div class="finding-item ${cls}" data-line="${f.line}">${icon} ${escapeHtml(f.message)}</div>`;
  }).join('');
  const badges = (errors > 0 ? `<span class="count-badge badge-error">${errors} error${errors > 1 ? 's' : ''}</span>` : '')
    + (warnings > 0 ? `<span class="count-badge badge-warning">${warnings} warning${warnings > 1 ? 's' : ''}</span>` : '')
    + (infos > 0 ? `<span class="count-badge badge-info">${infos} info</span>` : '');
  return `<div class="findings-section">
    <div class="findings-header">&#x1F50D; Orphan Check ${badges}</div>
    <div class="findings-list">${items}</div>
  </div>`;
}

function renderTree(nodes: Node[]): string {
  if (!nodes.length) return '';

  return `<ul>${nodes
    .map(n => {
      const depthClass = `depth-${n.depth % 5}`;
      
      let label: string;
      if (n.type === 'else') {
        label = 'ELSE';
      } else if (n.type === 'for') {
        label = `FOR ${escapeHtml(n.condition || '')}`;
      } else {
        label = `${n.type.toUpperCase()} ${escapeHtml(n.condition || '')}`;
      }
      
      const hasChildren = n.children.length > 0;
      const expandIcon = hasChildren ? '<span class="expand-icon">▼</span>' : '<span class="expand-icon" style="visibility:hidden">▶</span>';
      const childrenHtml = hasChildren ? `<div class="children expanded">${renderTree(n.children)}</div>` : '';

      return `<li>
        <div class="depth-line ${depthClass}"></div>
        <div class="node-container">
          ${expandIcon}
          <span class="node-label ${n.type}" data-line="${n.line}" data-endline="${n.endLine ?? n.line}">${label}</span>
        </div>
        ${childrenHtml}
      </li>`;
    })
    .join('')}</ul>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function deactivate() {}
