# Reports

This folder keeps the reports changed in the last 30 days. Older ones are in git, at a tag:

| Tag | Commit | Holds |
| --- | --- | --- |
| `archive/reports-2026-12-23` | `8ffcfcf77` | every report last changed before Nov 23, 2026 |

If `reports/ov-N` isn't here, look for it at the tag:

```sh
git ls-tree --name-only archive/reports-2026-12-23 reports/
git show archive/reports-2026-12-23:reports/ov-1350/README.md
git checkout archive/reports-2026-12-23 -- reports/ov-1350   # bring one back
```

If your clone doesn't have the tag, use the commit: it is on `main`.

To archive again, tag the commit before the removal `archive/reports-<date>` and add a row above.
Don't move an old tag: a later commit no longer holds what it does. Before you remove a report,
`git grep` its path. Move a file that code reads into the reader's fixtures, and point links at the tag.
