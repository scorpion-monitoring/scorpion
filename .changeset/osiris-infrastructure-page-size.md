---
'scorpion': patch
---

**The OSIRIS dry run and import no longer fail with `too-large`** when OSIRIS lists many infrastructures with logos. OSIRIS sends the images inside that list, so a page of 100 infrastructures could pass the limit of 5 MB per answer. Scorpion now reads the list 10 infrastructures at a time. Nothing to change in the settings: run `scorpion osiris-dry-run` again.
