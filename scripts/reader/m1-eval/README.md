# Running the M1 evaluation

Run from the Reader checkout. Use the same target repository revision for both conditions and for checking citations. Collect model responses before generating the pack. Stephen supplies the human grades.

```sh
node scripts/reader/m1-eval/cli.ts generate-blind-pack \
  --questions questions.json --answers answers.json --repo /path/to/repo \
  --out docs/reader/m1-blind-eval --anchors flows.json --wiki-pages pages.json
node scripts/reader/m1-eval/cli.ts score \
  --sheet docs/reader/m1-blind-eval/grading-sheet.md \
  --key docs/reader/m1-blind-eval/blinding-key.json
node scripts/reader/m1-eval/cli.ts check-citations --repo /path/to/repo --answers answers.json
node scripts/reader/m1-eval/cli.ts replay-commits --repo /path/to/repo --nodes nodes.json --count 30
```

All input files contain JSON arrays.

| Input                | Example element or contract                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Questions            | `{"id":"q01","category":"location","text":"Where is a retry scheduled?"}`. Include location, flow, invariant and exactly five trap questions among 20. The author verifies that each trap asks about a nonexistent path. For blind review these path-existence questions appear under location. The key retains their trap category for scoring. |
| Answers              | `{"questionId":"q01","condition":"no-map","run":1,"text":"See src/jobs.ts:8-12."}`. Supply runs 1, 2 and 3 in each of the no-map and with-map-mcp conditions. Citation checks alone require only the text field.                                                                                                                                 |
| Flows and wiki pages | `{"name":"Retries","anchors":[{"claim":"The scheduler retries once.","anchor":"src/jobs.ts:8-12","summary":"The branch checks the attempt count."}]}`. Supply at least one anchor per flow and five per wiki page.                                                                                                                               |
| Nodes                | Reader nodes confirmed at the commit immediately preceding the replay window, including id, status and anchors. Only code anchors affect node status.                                                                                                                                                                                            |

Use a new output directory for each pack. Supply an optional private `--seed` to reproduce assignments and sampling. Review any prose-leak warnings before handing Stephen the four Markdown files. Keep the JSON key private until grading is complete.

Scoring reports accuracy and support as fractions, and the accuracy difference in percentage points. A zero citation sample or an omitted support sample has a null rate and cannot pass. Q4 is checked per page. Q6 and Q9 remain human judgments recorded on the sheet.

Replay walks the last 30 first-parent commits through HEAD by default. Each newly triggered node status counts once, including a subsequent transition from needs-review to stale. The report measures triggers per commit. Human handling time for M1-4 must be measured during the pilot. Use `--out /path/to/report.json` to save a new report outside the target repository.
