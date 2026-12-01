import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseJinja } from './parser';
import { detectOrphans, OrphanFinding } from './orphan-detector';

// ------------------------------------------------------------------
// Test helpers
//
// Each test builds a template string, splits it into `lines` the same
// way the extension does (text.split(/\r?\n/)), parses it with
// parseJinja, then runs detectOrphans(tree, lines) and asserts on the
// returned findings.
//
// Assertions are order-independent: we filter findings by `type`
// (and where relevant `severity`/`line`) and then check presence,
// count, line number, and message substring. This keeps the tests
// stable regardless of the order in which the detector emits findings.
//
// `type`/`severity` are asserted as string literals (not imported
// union members) so the suite COMPILES even before the implementation
// adds the new union values. The tests are EXPECTED TO FAIL at runtime
// until the detector fixes land.
// ------------------------------------------------------------------

function run(text: string): OrphanFinding[] {
  const lines = text.split(/\r?\n/);
  const tree = parseJinja(text);
  return detectOrphans(tree, lines);
}

function byType(findings: OrphanFinding[], type: string): OrphanFinding[] {
  return findings.filter((f) => (f.type as string) === type);
}

function bySeverity(findings: OrphanFinding[], severity: string): OrphanFinding[] {
  return findings.filter((f) => (f.severity as string) === severity);
}

// ==================================================================
// Preservation — existing behaviors must keep working
// ==================================================================

describe('detectOrphans — preservation of existing behaviors', () => {

  it('flags an empty if branch (empty-branch, warning)', () => {
    const text = [
      '{% if x %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const empties = byType(findings, 'empty-branch');
    assert.strictEqual(empties.length, 1);
    assert.strictEqual(empties[0].severity as string, 'warning');
    assert.strictEqual(empties[0].line, 0);
  });

  it('does NOT flag a non-empty if branch as empty-branch (clean case)', () => {
    const text = [
      '{% if x %}',
      '  content',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'empty-branch').length, 0);
  });

  it('flags a duplicate condition in one if-chain (duplicate-condition, warning)', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% elif a %}',
      '  two',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const dupes = byType(findings, 'duplicate-condition');
    assert.strictEqual(dupes.length, 1);
    assert.strictEqual(dupes[0].severity as string, 'warning');
    // the duplicate is the elif on line index 2 (1-based line 3)
    assert.strictEqual(dupes[0].line, 2);
  });

  it('does NOT flag distinct conditions in one if-chain (clean case)', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% elif b %}',
      '  two',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'duplicate-condition').length, 0);
  });

  it('flags contradictory nesting: {% if not x %} inside {% if x %} (contradictory-nesting, warning)', () => {
    const text = [
      '{% if x %}',
      '  {% if not x %}',
      '    never',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const contra = byType(findings, 'contradictory-nesting');
    assert.strictEqual(contra.length, 1);
    assert.strictEqual(contra[0].severity as string, 'warning');
    // inner `if not x` opens on line index 1
    assert.strictEqual(contra[0].line, 1);
  });

  it('does NOT flag compatible nesting (clean case)', () => {
    const text = [
      '{% if x %}',
      '  {% if y %}',
      '    content',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'contradictory-nesting').length, 0);
  });

  it('produces ZERO findings for a fully clean if/elif/else/endif template', () => {
    const text = [
      '{% if a %}',
      '  val_a',
      '{% elif b %}',
      '  val_b',
      '{% else %}',
      '  val_c',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(findings.length, 0);
  });
});

// ==================================================================
// Fix #1 — identical-content keyed on FULL body (info)
// ==================================================================

describe('detectOrphans — identical-content via full body', () => {

  it('does NOT flag branches that share the first 3 lines but differ on line 4 (preview-bug regression guard)', () => {
    // The 3-line preview of both branches is identical (L1..L3), but the
    // full bodies diverge on the 4th content line. The old preview-based
    // check would wrongly flag these; the fixed full-body check must not.
    const text = [
      '{% if a %}',
      '  shared1',
      '  shared2',
      '  shared3',
      '  only_in_a',
      '{% elif b %}',
      '  shared1',
      '  shared2',
      '  shared3',
      '  only_in_b',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'identical-content').length, 0);
  });

  it('flags two branches whose FULL bodies are identical (identical-content, info)', () => {
    const text = [
      '{% if a %}',
      '  same1',
      '  same2',
      '  same3',
      '  same4',
      '{% elif b %}',
      '  same1',
      '  same2',
      '  same3',
      '  same4',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const ident = byType(findings, 'identical-content');
    assert.strictEqual(ident.length, 1);
    assert.strictEqual(ident[0].severity as string, 'info');
    // the later (elif) branch opens on line index 5; message references
    // the earlier branch's 1-based line number (line 1).
    assert.strictEqual(ident[0].line, 5);
    assert.ok(
      ident[0].message.includes('line 1'),
      `expected message to reference earlier branch line 1, got: ${ident[0].message}`
    );
  });

  it('does NOT flag two empty branches as identical-content (empty-branch owns them)', () => {
    const text = [
      '{% if a %}',
      '{% elif b %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'identical-content').length, 0);
  });

  it('treats bodies differing only by a {#..#} comment or block-boundary line as identical', () => {
    // Branch A has a jinja comment line; branch B does not. Those lines are
    // excluded from the body, so the real bodies are identical → flagged.
    const text = [
      '{% if a %}',
      '{# just a comment #}',
      '  real1',
      '  real2',
      '{% elif b %}',
      '  real1',
      '  real2',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const ident = byType(findings, 'identical-content');
    assert.strictEqual(ident.length, 1);
    assert.strictEqual(ident[0].severity as string, 'info');
  });
});

// ==================================================================
// Fix #2 — unclosed blocks / orphan end tokens (error)
// ==================================================================

describe('detectOrphans — unclosed / orphan end tokens', () => {

  it('flags an unclosed {% if %} with no {% endif %} (unclosed-block, error)', () => {
    const text = [
      '{% if x %}',
      '  content'
    ].join('\n');
    const findings = run(text);
    const unclosed = byType(findings, 'unclosed-block');
    assert.strictEqual(unclosed.length, 1);
    assert.strictEqual(unclosed[0].severity as string, 'error');
    assert.strictEqual(unclosed[0].line, 0);
    assert.ok(
      unclosed[0].message.includes('Unclosed'),
      `expected "Unclosed" in message, got: ${unclosed[0].message}`
    );
    assert.ok(
      unclosed[0].message.includes('line 1'),
      `expected opening line number 1 in message, got: ${unclosed[0].message}`
    );
  });

  it('flags an unclosed {% for %} with no {% endfor %} (unclosed-block, error, names FOR)', () => {
    const text = [
      '{% for i in xs %}',
      '  {{ i }}'
    ].join('\n');
    const findings = run(text);
    const unclosed = byType(findings, 'unclosed-block');
    assert.strictEqual(unclosed.length, 1);
    assert.strictEqual(unclosed[0].severity as string, 'error');
    assert.strictEqual(unclosed[0].line, 0);
    assert.ok(
      unclosed[0].message.includes('Unclosed'),
      `expected "Unclosed" in message, got: ${unclosed[0].message}`
    );
    assert.ok(
      /FOR/i.test(unclosed[0].message),
      `expected FOR named in message, got: ${unclosed[0].message}`
    );
  });

  it('flags a stray {% endif %} with no opener (orphan-end, error)', () => {
    const text = '{% endif %}';
    const findings = run(text);
    const orphans = byType(findings, 'orphan-end');
    assert.strictEqual(orphans.length, 1);
    assert.strictEqual(orphans[0].severity as string, 'error');
    assert.strictEqual(orphans[0].line, 0);
    assert.ok(
      orphans[0].message.includes('Orphan'),
      `expected "Orphan" in message, got: ${orphans[0].message}`
    );
    assert.ok(
      orphans[0].message.includes('endif'),
      `expected "endif" in message, got: ${orphans[0].message}`
    );
  });

  it('flags a stray {% endfor %} with no opener (orphan-end, error, names endfor)', () => {
    const text = '{% endfor %}';
    const findings = run(text);
    const orphans = byType(findings, 'orphan-end');
    assert.strictEqual(orphans.length, 1);
    assert.strictEqual(orphans[0].severity as string, 'error');
    assert.strictEqual(orphans[0].line, 0);
    assert.ok(
      orphans[0].message.includes('endfor'),
      `expected "endfor" in message, got: ${orphans[0].message}`
    );
  });

  it('flags a commented unclosed # {%- if X %} with no # {%- endif %} (unclosed-block, error)', () => {
    const text = [
      '# {%- if METABASE %}',
      '  metabase: true'
    ].join('\n');
    const findings = run(text);
    const unclosed = byType(findings, 'unclosed-block');
    assert.strictEqual(unclosed.length, 1);
    assert.strictEqual(unclosed[0].severity as string, 'error');
    assert.strictEqual(unclosed[0].line, 0);
  });

  it('produces NO unclosed/orphan errors for well-formed nested blocks', () => {
    const text = [
      '{% if outer %}',
      '  {% for i in xs %}',
      '    {{ i }}',
      '  {% endfor %}',
      '  {% if inner %}',
      '    content',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'unclosed-block').length, 0);
    assert.strictEqual(byType(findings, 'orphan-end').length, 0);
  });
});

// ==================================================================
// Fix #3 — elif/else ordering (else-order, warning)
// ==================================================================

describe('detectOrphans — elif/else ordering', () => {

  it('flags an elif appearing after an else (else-order, warning, "ELIF after ELSE")', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% else %}',
      '  two',
      '{% elif b %}',
      '  three',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const ordering = byType(findings, 'else-order');
    const elifAfterElse = ordering.filter((f) => /ELIF after ELSE/i.test(f.message));
    assert.strictEqual(elifAfterElse.length, 1);
    assert.strictEqual(elifAfterElse[0].severity as string, 'warning');
    // the offending elif is on line index 4
    assert.strictEqual(elifAfterElse[0].line, 4);
  });

  it('flags a duplicate else in one chain (else-order, warning, "Duplicate ELSE")', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% else %}',
      '  two',
      '{% else %}',
      '  three',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const ordering = byType(findings, 'else-order');
    const dupElse = ordering.filter((f) => /Duplicate ELSE/i.test(f.message));
    assert.strictEqual(dupElse.length, 1);
    assert.strictEqual(dupElse[0].severity as string, 'warning');
    // second else is on line index 4
    assert.strictEqual(dupElse[0].line, 4);
  });

  it('does NOT flag a normal if/elif/else ordering', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% elif b %}',
      '  two',
      '{% else %}',
      '  three',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'else-order').length, 0);
  });
});

// ==================================================================
// Fix #4 — constant conditions: tautology / contradiction
// (constant-condition, warning)
// ==================================================================

describe('detectOrphans — constant conditions', () => {

  it('flags always-true {% if true %} with a following {% elif y %} (constant-condition, warning)', () => {
    const text = [
      '{% if true %}',
      '  always',
      '{% elif y %}',
      '  unreachable',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const consts = byType(findings, 'constant-condition');
    const alwaysTrue = consts.filter((f) => /Always-true/i.test(f.message));
    assert.strictEqual(alwaysTrue.length, 1);
    assert.strictEqual(alwaysTrue[0].severity as string, 'warning');
    // the always-true condition is the if on line index 0
    assert.strictEqual(alwaysTrue[0].line, 0);
    assert.ok(
      alwaysTrue[0].message.includes('true'),
      `expected raw condition "true" in message, got: ${alwaysTrue[0].message}`
    );
  });

  it('recognizes {% if True %} as a truthy constant (always-true)', () => {
    const text = [
      '{% if True %}',
      '  always',
      '{% else %}',
      '  unreachable',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const alwaysTrue = byType(findings, 'constant-condition')
      .filter((f) => /Always-true/i.test(f.message));
    assert.strictEqual(alwaysTrue.length, 1);
    assert.strictEqual(alwaysTrue[0].line, 0);
  });

  it('recognizes {% if 1 %} as a truthy constant (always-true)', () => {
    const text = [
      '{% if 1 %}',
      '  always',
      '{% else %}',
      '  unreachable',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const alwaysTrue = byType(findings, 'constant-condition')
      .filter((f) => /Always-true/i.test(f.message));
    assert.strictEqual(alwaysTrue.length, 1);
    assert.strictEqual(alwaysTrue[0].line, 0);
  });

  it('flags always-false {% if false %} (constant-condition, warning, "Always-false")', () => {
    const text = [
      '{% if false %}',
      '  never',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const alwaysFalse = byType(findings, 'constant-condition')
      .filter((f) => /Always-false/i.test(f.message));
    assert.strictEqual(alwaysFalse.length, 1);
    assert.strictEqual(alwaysFalse[0].severity as string, 'warning');
    assert.strictEqual(alwaysFalse[0].line, 0);
  });

  it('recognizes False, 0, none, None as falsy constants (always-false)', () => {
    const falsy = ['False', '0', 'none', 'None'];
    for (const token of falsy) {
      const text = [
        `{% if ${token} %}`,
        '  never',
        '{% endif %}'
      ].join('\n');
      const findings = run(text);
      const alwaysFalse = byType(findings, 'constant-condition')
        .filter((f) => /Always-false/i.test(f.message));
      assert.strictEqual(
        alwaysFalse.length,
        1,
        `expected one always-false finding for token "${token}"`
      );
      assert.strictEqual(alwaysFalse[0].line, 0);
    }
  });

  it('does NOT flag a real variable condition {% if x %} (conservative allowlist)', () => {
    const text = [
      '{% if x %}',
      '  content',
      '{% elif y %}',
      '  other',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'constant-condition').length, 0);
  });

  it('flags the commented form # {%- if true %} as always-true (constant-condition, warning)', () => {
    const text = [
      '# {%- if true %}',
      '  always: true',
      '# {%- elif y %}',
      '  unreachable: true',
      '# {%- endif %}'
    ].join('\n');
    const findings = run(text);
    const alwaysTrue = byType(findings, 'constant-condition')
      .filter((f) => /Always-true/i.test(f.message));
    assert.strictEqual(alwaysTrue.length, 1);
    assert.strictEqual(alwaysTrue[0].severity as string, 'warning');
    assert.strictEqual(alwaysTrue[0].line, 0);
  });
});

// ==================================================================
// Redundant nested conditions — a descendant if/elif whose normalized
// condition equals an ancestor if/elif condition on the path from the
// root is always true there (redundant-condition, warning).
// ==================================================================

describe('detectOrphans — redundant nested conditions', () => {

  it('flags a direct self-nested condition {% if x %} inside {% if x %} (redundant-condition, warning)', () => {
    const text = [
      '{% if x %}',
      '  {% if x %}',
      '    content',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const redundant = byType(findings, 'redundant-condition');
    assert.strictEqual(redundant.length, 1);
    assert.strictEqual(redundant[0].severity as string, 'warning');
    // inner `if x` opens on line index 1
    assert.strictEqual(redundant[0].line, 1);
    assert.ok(
      redundant[0].message.includes('line 2'),
      `expected inner line 2 (N) in message, got: ${redundant[0].message}`
    );
    assert.ok(
      redundant[0].message.includes('line 1'),
      `expected ancestor line 1 (M) in message, got: ${redundant[0].message}`
    );
  });

  it('flags a grandparent match across an intervening branch (if x > if y > if x)', () => {
    const text = [
      '{% if x %}',
      '  {% if y %}',
      '    {% if x %}',
      '      c',
      '    {% endif %}',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const redundant = byType(findings, 'redundant-condition');
    assert.strictEqual(redundant.length, 1);
    // innermost `if x` opens on line index 2, matching grandparent on line index 0
    assert.strictEqual(redundant[0].line, 2);
    assert.ok(
      redundant[0].message.includes('line 1'),
      `expected grandparent line 1 (M) in message, got: ${redundant[0].message}`
    );
  });

  it('normalizes whitespace and case: {% if  X  %} then {% if x %} is redundant', () => {
    const text = [
      '{% if  X  %}',
      '  {% if x %}',
      '    c',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    const redundant = byType(findings, 'redundant-condition');
    assert.strictEqual(redundant.length, 1);
    assert.strictEqual(redundant[0].line, 1);
  });

  it('flags the commented form # {%- if FOO %} nested in # {%- if FOO %} (redundant-condition, warning)', () => {
    const text = [
      '# {%- if FOO %}',
      '  foo: true',
      '# {%- if FOO %}',
      '  inner: true',
      '# {%- endif %}',
      '# {%- endif %}'
    ].join('\n');
    const findings = run(text);
    const redundant = byType(findings, 'redundant-condition');
    assert.strictEqual(redundant.length, 1);
    assert.strictEqual(redundant[0].severity as string, 'warning');
    // inner commented `if FOO` opens on line index 2
    assert.strictEqual(redundant[0].line, 2);
  });

  it('does NOT flag distinct nested conditions {% if x %} > {% if y %}', () => {
    const text = [
      '{% if x %}',
      '  {% if y %}',
      '    c',
      '  {% endif %}',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'redundant-condition').length, 0);
  });

  it('does NOT flag the same condition in two separate sibling branches', () => {
    const text = [
      '{% if x %}',
      '  a',
      '{% endif %}',
      '{% if x %}',
      '  b',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'redundant-condition').length, 0);
  });

  it('does NOT treat a for-loop variable as a condition (for x > if x is clean)', () => {
    const text = [
      '{% for x in items %}',
      '  {% if x %}',
      '    c',
      '  {% endif %}',
      '{% endfor %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'redundant-condition').length, 0);
  });
});

// ==================================================================
// Severity sanity — error severity exists and is used for structural
// defects (order-independent cross-check over several cases).
// ==================================================================

describe('detectOrphans — severity presence', () => {

  it('emits at least one error-severity finding for an unclosed block', () => {
    const findings = run('{% if x %}\n  content');
    assert.ok(bySeverity(findings, 'error').length >= 1);
  });

  it('emits no error-severity findings for a clean, balanced template', () => {
    const text = [
      '{% if a %}',
      '  one',
      '{% elif b %}',
      '  two',
      '{% endif %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(bySeverity(findings, 'error').length, 0);
  });
});
// ==================================================================
// for-else handling
// ==================================================================
describe('detectOrphans — for-else', () => {
  it('flags an empty for-else body as empty-branch', () => {
    const findings = run('{% for i in l %}\nx\n{% else %}\n{% endfor %}');
    const empties = byType(findings, 'empty-branch');
    assert.strictEqual(empties.length, 1);
    assert.strictEqual(empties[0].line, 2);
  });
  it('does not flag a populated for-else', () => {
    const findings = run('{% for i in l %}\nx\n{% else %}\nnone\n{% endfor %}');
    assert.strictEqual(findings.length, 0);
  });
  it('does not treat for-else as an if-chain else', () => {
    // A preceding sibling if-chain in the for body must not absorb the for's else.
    const text = [
      '{% for i in l %}',
      '{% if a %}',
      'x',
      '{% else %}',
      'y',
      '{% endif %}',
      '{% else %}',
      'x',
      '{% endfor %}'
    ].join('\n');
    const findings = run(text);
    assert.strictEqual(byType(findings, 'else-order').length, 0);
    assert.strictEqual(byType(findings, 'identical-content').length, 0);
    assert.strictEqual(byType(findings, 'unclosed-block').length, 0);
    assert.strictEqual(byType(findings, 'orphan-end').length, 0);
  });
});
// ==================================================================
// else-unreachable
// ==================================================================
describe('detectOrphans — else-unreachable', () => {
  it('flags the else of a chain whose if repeats an ancestor condition', () => {
    const text = '{% if x %}\n{% if x %}\na\n{% else %}\nb\n{% endif %}\n{% endif %}';
    const f = byType(run(text), 'else-unreachable');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].line, 3);
    assert.strictEqual(f[0].severity, 'warning');
    assert.ok(f[0].message.includes('ELSE at line 4 is unreachable'));
    assert.ok(f[0].message.includes('line 1'));
    assert.strictEqual(byType(run(text), 'redundant-condition').length, 1);
  });
  it('flags both elif and else of the chain', () => {
    const text = '{% if x %}\n{% if x %}\na\n{% elif y %}\nb\n{% else %}\nc\n{% endif %}\n{% endif %}';
    const f = byType(run(text), 'else-unreachable');
    assert.deepStrictEqual(f.map((x) => x.line).sort(), [3, 5]);
    const elif = f.find((x) => x.line === 3)!;
    assert.strictEqual(elif.condition, 'y');
  });
  it('works with commented style', () => {
    const text = '# {%- if x %}\n# {%- if x %}\na\n# {%- else %}\nb\n# {%- endif %}\n# {%- endif %}';
    const f = byType(run(text), 'else-unreachable');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].line, 3);
  });
  it('normalizes whitespace and case', () => {
    const text = '{% if Foo  is defined %}\n{% if foo is   DEFINED %}\na\n{% else %}\nb\n{% endif %}\n{% endif %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 1);
  });
  it('does not flag a distinct condition', () => {
    const text = '{% if x %}\n{% if y %}\na\n{% else %}\nb\n{% endif %}\n{% endif %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 0);
  });
  it('does not flag the same condition in a sibling', () => {
    const text = '{% if x %}\na\n{% endif %}\n{% if x %}\nb\n{% else %}\nc\n{% endif %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 0);
  });
  it('does not count an else ancestor', () => {
    const text = '{% if a %}\nq\n{% else %}\n{% if a %}\nb\n{% else %}\nc\n{% endif %}\n{% endif %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 0);
  });
  it('does not count a for ancestor', () => {
    const text = '{% for x in l %}\n{% if x %}\nb\n{% else %}\nc\n{% endif %}\n{% endfor %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 0);
  });
  it('does not flag a chain whose if is not redundant', () => {
    const text = '{% if x %}\n{% if y %}\na\n{% elif x %}\nb\n{% else %}\nc\n{% endif %}\n{% endif %}';
    assert.strictEqual(byType(run(text), 'else-unreachable').length, 0);
  });
});
// ==================================================================
// Regression — real-world sample
// ==================================================================
describe('detectOrphans — values.yaml.j2 regression', () => {
  it('still yields 5 redundant-condition + 1 identical-content and nothing else', () => {
    const file = path.resolve(__dirname, '..', 'values.yaml.j2');
    if (!fs.existsSync(file)) { return; }
    const findings = run(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(findings.length, 6);
    assert.strictEqual(byType(findings, 'redundant-condition').length, 5);
    assert.strictEqual(byType(findings, 'identical-content').length, 1);
    assert.strictEqual(byType(findings, 'else-unreachable').length, 0);
  });
});
