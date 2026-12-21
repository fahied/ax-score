# Credits

## The research this tool is based on

**AX Score** is an implementation of measurement methods from:

> **Gratiana Fu, Josh Beitler, and Brian Houck**
> *DevEx is for Humans, AX is for Agents: Measuring Context Health in Agentic Software Work*
> arXiv: [2611.33480](https://arxiv.org/abs/2611.33480) (2026)
> PDF: https://arxiv.org/pdf/2611.33480

The paper argues that coding agents "succeed or fail in the context humans
give them," and introduces **Agent Experience (AX)** — an instrument that
scores session transcripts rather than agent output. This tool operationalizes
three parts of that instrument:

| Paper concept | Where it lives in this repo |
| --- | --- |
| CAFE dimensions — Clarity, Actionability, Fidelity, Efficiency | `src/evaluator/rubric.ts` (the evaluator's system prompt) |
| 1–5 friction scale, 3 = normal competent baseline | `src/evaluator/rubric.ts`, `CLEAN_BASELINE` in `src/evaluator/flags.ts` |
| Diagnostic flag `F = 1[score < 3 OR baseline − score ≥ 2]` (absolute deficiency + relative decline) | `flagForDim` in `src/evaluator/flags.ts` |
| Fixed "clean" reference baseline | `baselineMode: "clean"` (the default) |

The rubric prompt is a **locked spec** adapted from the paper's Prompt 1: any
change bumps `RUBRIC_VERSION`, so a score produced under one rubric version is
never silently comparable to one from another. The prompt snapshot is written
to the extension's global storage on first use (`rubric-snapshots/`), which
also makes the tool's scoring auditable after the fact.

### Interpretive notes

- "Security is out of scope" in the rubric mirrors the paper's scoping: AX
  measures context friction, not vulnerabilities.
- Baseline modes `first-turn` and `manual` are this tool's extension of the
  paper's fixed-reference baseline, for sessions where the clean reference
  doesn't apply.

## Authorship

- **AX Score** (this extension) — Muhammad Fahied (`fahied`, on GitHub)
- **The AX / CAFE measurement instrument** — Gratiana Fu, Josh Beitler,
  Brian Houck. With thanks to the authors for publishing the framework
  openly.

## License

This repository is licensed under [MIT](LICENSE), which permits commercial
and non-commercial use with attribution.
