---
'scorpion': minor
---

Two new deployment profiles, `denbi` and `nfdi`: every module of `full` except `bibliometrics` (publications and citations). CI now builds and publishes the images of `full`, `core-only`, `denbi` and `nfdi` (`dev-<profile>`, `<x.y.z>-<profile>`); the `registry` image is no longer published, but `pnpm build --profile registry` still builds it.
