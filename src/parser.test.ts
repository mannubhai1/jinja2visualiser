import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { parseJinja, getContentPreview } from './parser';

describe('parseJinja', () => {

  it('parses a simple if/endif block', () => {
    const text = `{% if x %}\nhello\n{% endif %}`;
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'if');
    assert.strictEqual(tree[0].condition, 'x');
    assert.strictEqual(tree[0].line, 0);
    assert.strictEqual(tree[0].endLine, 2);
  });

  it('parses if/elif/else/endif', () => {
    const text = [
      '{% if a %}',
      '  val_a',
      '{% elif b %}',
      '  val_b',
      '{% else %}',
      '  val_c',
      '{% endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    // if, elif, else are siblings at the same level
    assert.strictEqual(tree.length, 3);
    assert.strictEqual(tree[0].type, 'if');
    assert.strictEqual(tree[0].condition, 'a');
    assert.strictEqual(tree[1].type, 'elif');
    assert.strictEqual(tree[1].condition, 'b');
    assert.strictEqual(tree[2].type, 'else');
  });

  it('parses nested if blocks', () => {
    const text = [
      '{% if outer %}',
      '  {% if inner %}',
      '    content',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'if');
    assert.strictEqual(tree[0].children.length, 1);
    assert.strictEqual(tree[0].children[0].type, 'if');
    assert.strictEqual(tree[0].children[0].condition, 'inner');
  });

  it('parses for loops', () => {
    const text = [
      '{% for item in items %}',
      '  {{ item }}',
      '{% endfor %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'for');
    assert.strictEqual(tree[0].condition, 'item in items');
  });

  // Fix #8: Multi-line conditions
  it('handles multi-line conditions', () => {
    const text = [
      '{% if very_long_condition',
      '   and another_condition %}',
      '  content',
      '{% endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'if');
    assert.ok(tree[0].condition!.includes('very_long_condition'));
    assert.ok(tree[0].condition!.includes('another_condition'));
  });

  it('handles multi-line for conditions', () => {
    const text = [
      '{% for item',
      '   in collection %}',
      '  {{ item }}',
      '{% endfor %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'for');
    assert.ok(tree[0].condition!.includes('item'));
    assert.ok(tree[0].condition!.includes('collection'));
  });

  // Commented Jinja2 syntax (YAML style)
  it('parses commented Jinja2 blocks (# {%- if ... %})', () => {
    const text = [
      '# {%- if METABASE %}',
      '  metabase: true',
      '# {%- endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'if');
    assert.strictEqual(tree[0].condition, 'METABASE');
  });

  it('parses nested commented blocks', () => {
    const text = [
      '# {%- if PAYCE %}',
      '  sbpe: true',
      '# {%- if RETAIL or IP %}',
      '    pom: true',
      '# {%- endif %}',
      '# {%- endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    // Inner if is a child of the outer if
    assert.strictEqual(tree[0].children.length, 1);
    assert.strictEqual(tree[0].children[0].condition, 'RETAIL or IP');
  });

  it('handles whitespace-only trim markers {%- and -%}', () => {
    const text = `{%- if x -%}\nhello\n{%- endif -%}`;
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].condition, 'x');
  });

  it('returns empty array for no Jinja syntax', () => {
    const text = 'just some plain text\nno jinja here';
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 0);
  });

  it('handles unmatched endif gracefully (no crash)', () => {
    const text = '{% endif %}';
    const tree = parseJinja(text);
    // Should not crash, just returns empty (nothing on the stack to pop)
    assert.strictEqual(tree.length, 0);
  });

  it('handles unclosed if gracefully (no crash)', () => {
    const text = '{% if x %}\n  content';
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].type, 'if');
    // endLine stays at the opening line since there's no endif
    assert.strictEqual(tree[0].endLine, 0);
  });
});

describe('getContentPreview', () => {

  // Fix #10: content preview stops at block boundaries
  it('stops at the next block boundary', () => {
    const lines = [
      '{% if x %}',
      '  content line 1',
      '  content line 2',
      '{% elif y %}',
      '  other content'
    ];
    const preview = getContentPreview(lines, 0);
    assert.ok(preview.includes('content line 1'));
    assert.ok(preview.includes('content line 2'));
    assert.ok(!preview.includes('other content'));
  });

  it('stops at commented block boundaries (# {%- if ...)', () => {
    const lines = [
      '# {%- if PAYCE %}',
      '  sbpe: true',
      '# {%- if RETAIL %}',
      '  pom: true'
    ];
    const preview = getContentPreview(lines, 0);
    assert.ok(preview.includes('sbpe: true'));
    assert.ok(!preview.includes('pom: true'));
  });

  it('returns "No content" for empty blocks', () => {
    const lines = [
      '{% if x %}',
      '{% endif %}'
    ];
    const preview = getContentPreview(lines, 0);
    assert.strictEqual(preview, 'No content');
  });

  it('limits to 3 lines max', () => {
    const lines = [
      '{% if x %}',
      '  line1',
      '  line2',
      '  line3',
      '  line4',
      '  line5',
      '{% endif %}'
    ];
    const preview = getContentPreview(lines, 0);
    const previewLines = preview.split('\n');
    assert.strictEqual(previewLines.length, 3);
  });

  it('skips Jinja comment lines ({#)', () => {
    const lines = [
      '{% if x %}',
      '{# this is a comment #}',
      '  actual content',
      '{% endif %}'
    ];
    const preview = getContentPreview(lines, 0);
    assert.ok(!preview.includes('this is a comment'));
    assert.ok(preview.includes('actual content'));
  });
});
// ==================================================================
// elif/else depth and for-else handling
//
// Representation: elif/else take the depth of the `if` they continue.
// An `else` whose innermost open block is a `for` is a CHILD of that
// `for` (type 'else', forElse: true); the `for` spans through endfor.
// ==================================================================
describe('parseJinja — elif/else depth', () => {
  it('gives if/elif/else of a top-level chain the same depth', () => {
    const text = '{% if a %}\nx\n{% elif b %}\ny\n{% else %}\nz\n{% endif %}';
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 3);
    assert.deepStrictEqual(tree.map((n) => n.depth), [0, 0, 0]);
  });
  it('gives members of a nested chain depth 1', () => {
    const text = [
      '{% if outer %}',
      '{% if a %}',
      'x',
      '{% elif b %}',
      'y',
      '{% else %}',
      'z',
      '{% endif %}',
      '{% endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree[0].depth, 0);
    const inner = tree[0].children;
    assert.strictEqual(inner.length, 3);
    assert.deepStrictEqual(inner.map((n) => n.depth), [1, 1, 1]);
  });
  it('keeps if and for depths unchanged', () => {
    const text = '{% if a %}\n{% for i in l %}\nx\n{% endfor %}\n{% endif %}';
    const tree = parseJinja(text);
    assert.strictEqual(tree[0].depth, 0);
    assert.strictEqual(tree[0].children[0].type, 'for');
    assert.strictEqual(tree[0].children[0].depth, 1);
  });
});
describe('parseJinja — for-else', () => {
  it('spans the for through endfor and attaches else as its child', () => {
    const text = '{% for i in items %}\n{{i}}\n{% else %}\nnone\n{% endfor %}';
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    const forNode = tree[0];
    assert.strictEqual(forNode.type, 'for');
    assert.strictEqual(forNode.line, 0);
    assert.strictEqual(forNode.endLine, 4);
    assert.strictEqual(forNode.children.length, 1);
    const elseNode = forNode.children[0];
    assert.strictEqual(elseNode.type, 'else');
    assert.strictEqual(elseNode.line, 2);
    assert.strictEqual(elseNode.endLine, 4);
    assert.strictEqual(elseNode.depth, 1);
  });
  it('leaves a plain for without else unchanged', () => {
    const tree = parseJinja('{% for i in items %}\nx\n{% endfor %}');
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].endLine, 2);
    assert.strictEqual(tree[0].children.length, 0);
  });
  it('keeps the surrounding if chain intact around a nested for-else', () => {
    const text = [
      '{% if a %}',
      '{% for i in l %}',
      'x',
      '{% else %}',
      'none',
      '{% endfor %}',
      '{% else %}',
      'other',
      '{% endif %}'
    ].join('\n');
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 2);
    assert.strictEqual(tree[0].type, 'if');
    assert.strictEqual(tree[1].type, 'else');
    assert.strictEqual(tree[1].line, 6);
    assert.strictEqual(tree[1].endLine, 8);
    assert.strictEqual(tree[1].depth, 0);
    const forNode = tree[0].children[0];
    assert.strictEqual(forNode.type, 'for');
    assert.strictEqual(forNode.endLine, 5);
    assert.strictEqual(forNode.children[0].type, 'else');
    assert.strictEqual(forNode.children[0].line, 3);
  });
  it('handles commented style inside a for', () => {
    const text = '# {%- for i in l %}\nx\n# {%- else %}\nnone\n# {%- endfor %}';
    const tree = parseJinja(text);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].endLine, 4);
    assert.strictEqual(tree[0].children.length, 1);
    assert.strictEqual(tree[0].children[0].type, 'else');
    assert.strictEqual(tree[0].children[0].line, 2);
  });
});
