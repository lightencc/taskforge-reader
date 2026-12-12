# Blind grading for Stephen

Keep blinding-key.json sealed until you have saved the completed sheet. Work from questions.md, blind-answers.md, and the repository. Grade both candidates independently against the code for each run. Only Stephen assigns correctness and support. Record 1 for correct, 0 for incorrect, and reasons in Notes. In sections 2 and 3 mark each anchor 支持 or 不支持 and complete the diagram and hierarchy checks. Leave identifiers and the pack fingerprint intact.

After grading, from the repository root run:

    node scripts/reader/m1-eval/cli.ts score --sheet docs/reader/m1-blind-eval/grading-sheet.md --key docs/reader/m1-blind-eval/blinding-key.json
