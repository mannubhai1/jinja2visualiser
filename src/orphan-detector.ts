// ------------------------------
// Orphaned configuration detection
// ------------------------------
import { Node } from './parser';

export interface OrphanFinding {
  type: 'empty-branch' | 'duplicate-condition' | 'contradictory-nesting' | 'identical-content'
    | 'unclosed-block' | 'orphan-end' | 'else-order' | 'constant-condition' | 'redundant-condition' | 'else-unreachable';
  line: number;
  endLine?: number;
  condition?: string;
  message: string;
  severity: 'warning' | 'info' | 'error';
}

// Shared regex for any Jinja block boundary line (including commented ones).
const blockBoundaryRegex = /(?:#\s*)?\{%-?\s*(if|elif|else|endif|for|endfor)\b/;

/**
 * Detect orphaned/unreachable configuration in parsed Jinja2 trees.
 */
export function detectOrphans(nodes: Node[], lines: string[]): OrphanFinding[] {
  const findings: OrphanFinding[] = [];
  checkBlockBalance(lines, findings);
  walkTree(nodes, lines, findings);
  return findings;
}

function walkTree(
  nodes: Node[],
  lines: string[],
  findings: OrphanFinding[],
  ancestorConds: Array<{ norm: string; line: number }> = [],
): void {
  checkDuplicateConditions(nodes, findings);
  checkIdenticalContent(nodes, lines, findings);
  checkElseOrdering(nodes, findings);
  checkConstantConditions(nodes, findings);
  checkUnreachableElse(nodes, ancestorConds, findings);
  for (const node of nodes) {
    checkEmptyBranch(node, lines, findings);
    checkContradictoryNesting(node, findings);
    checkRedundantCondition(node, ancestorConds, findings);
    if (node.children.length > 0) {
      // Only if/elif conditions guarantee a value for descendants — never for/else.
      const nextAncestors =
        (node.type === 'if' || node.type === 'elif') && node.condition
          ? [...ancestorConds, { norm: normalizeCondition(node.condition), line: node.line }]
          : ancestorConds;
      walkTree(node.children, lines, findings, nextAncestors);
    }
  }
}

function checkEmptyBranch(node: Node, lines: string[], findings: OrphanFinding[]): void {
  if (node.endLine === undefined) { return; }
  const startLine = node.line;
  const endLine = node.endLine;
  if (endLine <= startLine) { return; }

  const blockBoundary = /(?:#\s*)?\{%-?\s*(if|elif|else|endif|for|endfor)\b/;
  let hasContent = false;
  for (let i = startLine + 1; i <= endLine; i++) {
    const trimmed = lines[i]?.trim() ?? '';
    if (trimmed && !blockBoundary.test(trimmed) && !trimmed.startsWith('{#')) {
      hasContent = true;
      break;
    }
  }
  if (!hasContent) {
    findings.push({
      type: 'empty-branch',
      line: startLine,
      endLine,
      condition: node.condition,
      message: `Empty ${node.type.toUpperCase()} branch${node.condition ? ` (${node.condition})` : ''} at line ${startLine + 1}`,
      severity: 'warning',
    });
  }
}


function checkDuplicateConditions(nodes: Node[], findings: OrphanFinding[]): void {
  const chains = buildIfChains(nodes);
  for (const chain of chains) {
    const seen = new Map<string, number>();
    for (const node of chain) {
      if (!node.condition) { continue; }
      const normalized = normalizeCondition(node.condition);
      if (seen.has(normalized)) {
        findings.push({
          type: 'duplicate-condition',
          line: node.line,
          condition: node.condition,
          message: `Duplicate condition "${node.condition}" — same as line ${seen.get(normalized)! + 1}. Branch is unreachable.`,
          severity: 'warning',
        });
      } else {
        seen.set(normalized, node.line);
      }
    }
  }
}

function checkContradictoryNesting(node: Node, findings: OrphanFinding[]): void {
  if (!node.condition) { return; }
  for (const child of node.children) {
    if (!child.condition) { continue; }
    if (isContradiction(node.condition, child.condition)) {
      findings.push({
        type: 'contradictory-nesting',
        line: child.line,
        condition: child.condition,
        message: `Contradictory: "${child.condition}" inside "${node.condition}" — inner block is always unreachable.`,
        severity: 'warning',
      });
    }
  }
}

// A descendant if/elif whose normalized condition equals an ancestor if/elif
// condition on the path from the root is always true there — hence redundant.
// The always-true twin of checkContradictoryNesting. Conservative: exact
// normalized-equality only, no implication logic (zero false positives).
function checkRedundantCondition(
  node: Node,
  ancestorConds: Array<{ norm: string; line: number }>,
  findings: OrphanFinding[],
): void {
  if (node.type !== 'if' && node.type !== 'elif') { return; }
  if (!node.condition) { return; }
  const norm = normalizeCondition(node.condition);
  for (const ancestor of ancestorConds) {
    if (ancestor.norm === norm) {
      findings.push({
        type: 'redundant-condition',
        line: node.line,
        condition: node.condition,
        message: `Redundant condition "${node.condition}" at line ${node.line + 1} — already guaranteed by the same condition at line ${ancestor.line + 1}. Always true here.`,
        severity: 'warning',
      });
      break; // one finding per node even if multiple ancestors match
    }
  }
}

// An if-chain whose `if` condition equals an ancestor if/elif condition is
// always true, so every elif/else of that chain is unreachable. Exact
// normalized equality only. Complements checkRedundantCondition (which reports
// the `if` itself).
function checkUnreachableElse(
  nodes: Node[],
  ancestorConds: Array<{ norm: string; line: number }>,
  findings: OrphanFinding[],
): void {
  if (ancestorConds.length === 0) { return; }
  for (const chain of buildIfChains(nodes)) {
    const head = chain[0];
    if (head.type !== 'if' || !head.condition) { continue; }
    const norm = normalizeCondition(head.condition);
    const ancestor = ancestorConds.find((a) => a.norm === norm);
    if (!ancestor) { continue; }
    for (const node of chain.slice(1)) {
      findings.push({
        type: 'else-unreachable',
        line: node.line,
        condition: node.condition,
        message: `${node.type.toUpperCase()} at line ${node.line + 1} is unreachable — "${head.condition}" at line ${ancestor.line + 1} is already true here`,
        severity: 'warning',
      });
    }
  }
}
function checkIdenticalContent(nodes: Node[], lines: string[], findings: OrphanFinding[]): void {
  const chains = buildIfChains(nodes);
  for (const chain of chains) {
    const contentMap = new Map<string, number>();
    for (const node of chain) {
      const content = getFullBody(node, lines);
      if (!content) { continue; }
      if (contentMap.has(content)) {
        findings.push({
          type: 'identical-content',
          line: node.line,
          condition: node.condition,
          message: `Identical content as branch at line ${contentMap.get(content)! + 1} — possible redundant branch.`,
          severity: 'info',
        });
      } else {
        contentMap.set(content, node.line);
      }
    }
  }
}

// Derive the full body text of a branch by reading the lines between the
// opening tag and endLine, excluding Jinja block-boundary lines and
// {#...#} comment lines. Returns '' for empty/undefined bodies.
function getFullBody(node: Node, lines: string[]): string {
  if (node.endLine === undefined) { return ''; }
  const startLine = node.line;
  const endLine = node.endLine;
  if (endLine <= startLine) { return ''; }

  const bodyLines: string[] = [];
  for (let i = startLine + 1; i <= endLine; i++) {
    const trimmed = lines[i]?.trim() ?? '';
    if (trimmed && !blockBoundaryRegex.test(trimmed) && !trimmed.startsWith('{#')) {
      bodyLines.push(trimmed);
    }
  }
  return bodyLines.join('\n');
}

// Fix #2: independent token-balance scan over raw `lines`. Reuses the
// parser's exact tag regexes and multi-line join logic so line indices stay
// aligned, and captures both unclosed openers and orphan end-tokens that the
// parser silently drops.
function checkBlockBalance(lines: string[], findings: OrphanFinding[]): void {
  const ifRegex = /(?:#\s*)?\{%-?\s*if\s+(.*?)\s*-?%\}/;
  const elifRegex = /(?:#\s*)?\{%-?\s*elif\s+(.*?)\s*-?%\}/;
  const elseRegex = /(?:#\s*)?\{%-?\s*else\s*-?%\}/;
  const endifRegex = /(?:#\s*)?\{%-?\s*endif\s*-?%\}/;
  const forRegex = /(?:#\s*)?\{%-?\s*for\s+(.*?)\s*-?%\}/;
  const endforRegex = /(?:#\s*)?\{%-?\s*endfor\s*-?%\}/;
  const openTagRegex = /(?:#\s*)?\{%-?\s*(if|elif|for)\s+(.*)/;

  const stack: Array<{ kind: 'if' | 'for'; line: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Mirror the parser's multi-line tag join (parser.ts lines 27-39).
    if (openTagRegex.test(line) && !/%\}/.test(line)) {
      let joined = line;
      let j = i + 1;
      while (j < lines.length && !/%\}/.test(joined)) {
        joined += ' ' + lines[j].trim();
        j++;
      }
      line = joined;
    }

    if (ifRegex.test(line)) {
      stack.push({ kind: 'if', line: i });
    } else if (elifRegex.test(line) || elseRegex.test(line)) {
      // elif/else continue the current if — they do not change stack depth.
    } else if (endifRegex.test(line)) {
      if (stack.length && stack[stack.length - 1].kind === 'if') {
        stack.pop();
      } else {
        findings.push({
          type: 'orphan-end',
          line: i,
          message: `Orphan {% endif %} at line ${i + 1} — no matching {% if %}`,
          severity: 'error',
        });
      }
    } else if (forRegex.test(line)) {
      stack.push({ kind: 'for', line: i });
    } else if (endforRegex.test(line)) {
      if (stack.length && stack[stack.length - 1].kind === 'for') {
        stack.pop();
      } else {
        findings.push({
          type: 'orphan-end',
          line: i,
          message: `Orphan {% endfor %} at line ${i + 1} — no matching {% for %}`,
          severity: 'error',
        });
      }
    }
  }

  for (const opener of stack) {
    const label = opener.kind === 'if' ? 'IF' : 'FOR';
    findings.push({
      type: 'unclosed-block',
      line: opener.line,
      message: `Unclosed ${label} block opened at line ${opener.line + 1} — everything after is unreachable/misrendered`,
      severity: 'error',
    });
  }
}

// Fix #3: within a single if-chain, an elif after an else or a second else is
// unreachable.
function checkElseOrdering(nodes: Node[], findings: OrphanFinding[]): void {
  const chains = buildIfChains(nodes);
  for (const chain of chains) {
    let seenElse = false;
    for (const node of chain) {
      if (node.type === 'elif' && seenElse) {
        findings.push({
          type: 'else-order',
          line: node.line,
          condition: node.condition,
          message: `ELIF after ELSE at line ${node.line + 1} — unreachable`,
          severity: 'warning',
        });
      } else if (node.type === 'else') {
        if (seenElse) {
          findings.push({
            type: 'else-order',
            line: node.line,
            message: `Duplicate ELSE at line ${node.line + 1} — unreachable`,
            severity: 'warning',
          });
        }
        seenElse = true;
      }
    }
  }
}

// Fix #4: constant truthy/falsy literal conditions. Conservative allowlist
// only — no expression evaluation.
const truthyConstants = new Set(['true', '1']);
const falsyConstants = new Set(['false', '0', 'none']);

function checkConstantConditions(nodes: Node[], findings: OrphanFinding[]): void {
  const chains = buildIfChains(nodes);
  for (const chain of chains) {
    for (const node of chain) {
      if (!node.condition) { continue; }
      const normalized = normalizeCondition(node.condition);
      if (truthyConstants.has(normalized)) {
        findings.push({
          type: 'constant-condition',
          line: node.line,
          condition: node.condition,
          message: `Always-true condition "${node.condition}" at line ${node.line + 1} — following branches are unreachable`,
          severity: 'warning',
        });
      } else if (falsyConstants.has(normalized)) {
        findings.push({
          type: 'constant-condition',
          line: node.line,
          condition: node.condition,
          message: `Always-false condition "${node.condition}" at line ${node.line + 1} — branch is never executed`,
          severity: 'warning',
        });
      }
    }
  }
}

function buildIfChains(nodes: Node[]): Node[][] {
  const chains: Node[][] = [];
  let current: Node[] = [];
  for (const node of nodes) {
    if (node.type === 'if') {
      if (current.length > 0) { chains.push(current); }
      current = [node];
    } else if (node.forElse) {
      // for-else belongs to its for, never to an if-chain.
      if (current.length > 0) { chains.push(current); }
      current = [];
    } else if (node.type === 'elif' || node.type === 'else') {
      current.push(node);
    } else {
      if (current.length > 0) { chains.push(current); }
      current = [];
    }
  }
  if (current.length > 0) { chains.push(current); }
  return chains;
}

function normalizeCondition(condition: string): string {
  return condition.replace(/\s+/g, ' ').trim().toLowerCase();
}

function isContradiction(parent: string, child: string): boolean {
  const p = normalizeCondition(parent);
  const c = normalizeCondition(child);
  if (c === `not ${p}`) { return true; }
  if (p === `not ${c}`) { return true; }
  if (p.startsWith('not ') && c === p.slice(4)) { return true; }
  if (c.startsWith('not ') && p === c.slice(4)) { return true; }
  return false;
}
