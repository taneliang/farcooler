`nov14-group1781.output` is an unchanged copy of the local canary receipt
`workflow/receipts/wf1:fcaf0cbcf9c4c50b4a6871577e1ea137860880b82209270d3be9d4faa55ab543.output`.
The accompanying process receipt records a nonzero exit for `scripts/landing-gate`
on Nov 14, 2026, for `group-00000000000000001781-landing`. Its lane-gate output
contains the original missing-process_guard tracebacks and copy-ratchet failures.
The fixture intentionally includes passing commands and the changed-file header:
those paths must not be mistaken for failing checks.

`dec6-group11635.output` is written by hand, not a receipt. It has the shape of the
Dec 6 failure of group 11635 (ov-1683): the selection line first, listing changed
files whose names say "error" and "failed", then a failing step and the summary.
The paths, step and log names are made up.
