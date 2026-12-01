// ------------------------------
// Jinja2 parsing (simple & safe)
// ------------------------------
export interface Node {
  type: 'if' | 'elif' | 'else' | 'for';
  condition?: string;
  children: Node[];
  line: number;
  endLine?: number;
  contentPreview?: string;
  depth: number;
  // True for the `else` of a `for ... else ... endfor`. Such an else is a CHILD
  // of its `for` (not an if-chain sibling) and is never part of an if-chain.
  forElse?: boolean;
}

export function parseJinja(text: string): Node[] {
  const lines = text.split(/\r?\n/);
  const stack: Array<Node & { endLine: number }> = [];
  const root: Node[] = [];

  const ifRegex = /(?:#\s*)?\{%-?\s*if\s+(.*?)\s*-?%\}/;
  const elifRegex = /(?:#\s*)?\{%-?\s*elif\s+(.*?)\s*-?%\}/;
  const elseRegex = /(?:#\s*)?\{%-?\s*else\s*-?%\}/;
  const endifRegex = /(?:#\s*)?\{%-?\s*endif\s*-?%\}/;
  const forRegex = /(?:#\s*)?\{%-?\s*for\s+(.*?)\s*-?%\}/;
  const endforRegex = /(?:#\s*)?\{%-?\s*endfor\s*-?%\}/;

  // Fix #8: detect multi-line tags by checking for opening {%  without closing %}
  const openTagRegex = /(?:#\s*)?\{%-?\s*(if|elif|for)\s+(.*)/;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Fix #8: if line has an opening tag but no closing %}, join continuation lines
    if (openTagRegex.test(line) && !/%\}/.test(line)) {
      let joined = line;
      let j = i + 1;
      while (j < lines.length && !/%\}/.test(joined)) {
        joined += ' ' + lines[j].trim();
        j++;
      }
      line = joined;
    }

    let depth = stack.length;
    
    if (ifRegex.test(line)) {
      const condition = line.match(ifRegex)?.[1] ?? '';
      const node: Node & { endLine: number } = { 
        type: 'if', 
        condition, 
        children: [], 
        line: i, 
        endLine: i,
        depth,
        contentPreview: getContentPreview(lines, i)
      };

      if (stack.length) {
        stack[stack.length - 1].children.push(node);
      } else {
        root.push(node);
      }
      stack.push(node);
    }
    else if (elifRegex.test(line)) {
      if (stack.length) {
        stack[stack.length - 1].endLine = i - 1;
        stack.pop();
      }
      // elif shares the depth of the `if` it continues (read after the pop).
      depth = stack.length;
      const condition = line.match(elifRegex)?.[1] ?? '';
      const node: Node & { endLine: number } = { 
        type: 'elif', 
        condition, 
        children: [], 
        line: i, 
        endLine: i,
        depth,
        contentPreview: getContentPreview(lines, i)
      };
      if (stack.length) {
        stack[stack.length - 1].children.push(node);
      } else {
        root.push(node);
      }
      stack.push(node);
    }
    else if (elseRegex.test(line)) {
      // A second else directly inside a for-else closes the first one.
      if (stack.length && stack[stack.length - 1].forElse) {
        stack[stack.length - 1].endLine = i - 1;
        stack.pop();
      }
      const top = stack.length ? stack[stack.length - 1] : undefined;
      if (top && top.type === 'for') {
        // for-else: attach the else as a child of the for.
        depth = stack.length;
        const node: Node & { endLine: number } = {
          type: 'else',
          children: [],
          line: i,
          endLine: i,
          depth,
          forElse: true,
          contentPreview: getContentPreview(lines, i)
        };
        top.children.push(node);
        stack.push(node);
        continue;
      }
      if (stack.length) {
        stack[stack.length - 1].endLine = i - 1;
        stack.pop();
      }
      // else shares the depth of the `if` it continues (read after the pop).
      depth = stack.length;
      const node: Node & { endLine: number } = { 
        type: 'else', 
        children: [], 
        line: i, 
        endLine: i,
        depth,
        contentPreview: getContentPreview(lines, i)
      };
      if (stack.length) {
        stack[stack.length - 1].children.push(node);
      } else {
        root.push(node);
      }
      stack.push(node);
    }
    else if (endifRegex.test(line)) {
      if (stack.length) {
        stack[stack.length - 1].endLine = i;
        stack.pop();
      }
    }
    else if (forRegex.test(line)) {
      const condition = line.match(forRegex)?.[1] ?? '';
      const node: Node & { endLine: number } = { 
        type: 'for', 
        condition, 
        children: [], 
        line: i, 
        endLine: i,
        depth,
        contentPreview: getContentPreview(lines, i)
      };

      if (stack.length) {
        stack[stack.length - 1].children.push(node);
      } else {
        root.push(node);
      }
      stack.push(node);
    }
    else if (endforRegex.test(line)) {
      // Close a for-else's else first so the for spans through endfor.
      if (stack.length && stack[stack.length - 1].forElse) {
        stack[stack.length - 1].endLine = i;
        stack.pop();
      }
      if (stack.length) {
        stack[stack.length - 1].endLine = i;
        stack.pop();
      }
    }
  }

  return root;
}

export function getContentPreview(lines: string[], startLine: number): string {
  const previewLines: string[] = [];
  let count = 0;
  const maxLines = 3;
  
  // Regex to detect any Jinja block boundary (including commented ones)
  const blockBoundary = /(?:#\s*)?\{%-?\s*(if|elif|else|endif|for|endfor)\b/;
  
  for (let i = startLine + 1; i < lines.length && count < maxLines; i++) {
    const line = lines[i].trim();
    // Stop at block boundaries (both regular and commented)
    if (blockBoundary.test(line)) {
      break;
    }
    if (line && !line.startsWith('{#')) {
      previewLines.push(line);
      count++;
    }
  }
  
  return previewLines.join('\n') || 'No content';
}
