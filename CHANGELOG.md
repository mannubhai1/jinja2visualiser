# Change Log
## [0.0.7] - 2026-12-01
- Fixed tree depth: `elif` / `else` nodes now sit at the same level as their `if` (previously one level deeper, which skewed the indentation and colour bar)
- Fixed `{% for %}...{% else %}...{% endfor %}` parsing: the `for` now spans through `endfor` and the `else` belongs to the `for` instead of being treated as an `if` chain's `else`
- New warning: an `elif` / `else` branch is reported as unreachable when its `if` chain's condition is already guaranteed true by an enclosing condition
## [0.0.6]
- The `wholroyd.jinja` extension is now an optional suggestion instead of a hard dependency
- New dead-code (orphan) detector reporting error / warning / info findings: empty branches, duplicate, redundant, contradictory and constant conditions, unclosed and orphan blocks, `else` ordering problems and identical branch content

## [0.0.3]

- Block highlight on click — entire block boundary highlighted in editor
- Search/filter in tree — type to filter conditions
- Collapse All / Expand All buttons
- Theme-aware node colors (adapts to dark/light themes)
- Auto-detect Jinja2 syntax — preview icon only shows when `{%` is present
- Lowered VS Code engine requirement to 1.75.0

## [0.0.2]

- Auto-refresh on file changes
- Export to Mermaid diagram
- Click-to-navigate improvements

## [0.0.1]

- Initial release
- Basic if/else/elif/for block visualization
- Click-to-navigate functionality
