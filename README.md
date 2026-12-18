# Paint-by-Number Vectorizer

Turns a photo into a numbered paint-by-number outline (SVG at real canvas size) plus per-color
paint volumes (JSON) for a color-mixing machine.

## Run

```
npm install
npm run dev     # app, including saving projects to ./projects
npm run smoke   # headless pipeline check
npm run build   # type check + static build
```

## Branches

- `main`: what gets deployed. Changes arrive only by pull request from `dev`.
- `dev`: integration and testing. Changes arrive by pull request from a feature branch.
- Tags mark versions; `v1.0.0` is the baseline to compare new work against.
