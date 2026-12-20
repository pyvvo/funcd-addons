---
paths:
  - "e2e/**"
  - "*/examples/**"
  - "*/docs/**"
---

# KV durability

- funcd's `kvstore.engine` is `memory` unless its config sets it, even with `storage.mode: file`. A lane that checks
  that an add-on's KV data outlives funcd's restart sets `kvstore.engine: badger` in its funcd config, as
  `addon-rauthy-backchannel` does.
- An add-on whose records must survive a restart, such as rauthy's revocations Function, says in its docs that they do
  only with `kvstore.engine: badger`.
- Before calling a key lost across a restart a defect, read the run's funcd config for `kvstore.engine`.
