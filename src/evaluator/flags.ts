/**
 * Diagnostic flags — pure, deterministic, faithful to the paper.
 *
 *   F_jd = 1 [ score < 3  OR  (baseline - current) >= 2 ]
 *
 * Catches two distinct failure modes:
 *   (a) absolute — context is always bad on this dimension (score < 3)
 *   (b) relative decline — context degraded during the session (a 2-point
 *       drop from baseline, even into the "normal" 3; the *change* matters)
 *
 * No LLM involved: the model returns scores only, flags are computed here.
 */

export type Dim = "clarity" | "actionability" | "fidelity" | "efficiency";
export const DIMS: Dim[] = ["clarity", "actionability", "fidelity", "efficiency"];

/** Scores on the 1–5 friction scale (3 = normal, competent baseline). */
export type Scores = Record<Dim, number>;

export type FlagReason = "absolute" | "decline" | "absolute+decline";

export interface FlagResult {
  /** True for ANY dimension flagged. */
  any: boolean;
  /** Per-dimension flag state + which rule fired. */
  per: Record<Dim, { flag: boolean; reason: FlagReason | null; delta: number }>;
}

/** Fixed clean reference (the rubric's "normal, competent baseline"). */
export const CLEAN_BASELINE: Scores = { clarity: 3, actionability: 3, fidelity: 3, efficiency: 3 };

/**
 * Paper's flag formula for a single dimension.
 * Returns which rule(s) fired.
 */
export function flagForDim(score: number, baseline: number): { flag: boolean; reason: FlagReason | null; delta: number } {
  const absolute = score < 3;
  const decline = baseline - score >= 2;
  const delta = baseline - score;
  if (absolute && decline) return { flag: true, reason: "absolute+decline", delta };
  if (absolute) return { flag: true, reason: "absolute", delta };
  if (decline) return { flag: true, reason: "decline", delta };
  return { flag: false, reason: null, delta };
}

/** Compute flags for all four dimensions against a per-dimension baseline. */
export function computeFlags(scores: Scores, baseline: Scores): FlagResult {
  const per = {} as FlagResult["per"];
  let any = false;
  for (const d of DIMS) {
    const r = flagForDim(scores[d], baseline[d]);
    per[d] = r;
    any = any || r.flag;
  }
  return { any, per };
}

/**
 * Resolve the baseline for a session given the configured mode.
 *  - "clean":       fixed 3 on every dimension (paper default).
 *  - "first-turn":  the session's first evaluated prompt's scores.
 *  - "manual":      user-set per-dimension values.
 */
export function resolveBaseline(
  mode: "clean" | "first-turn" | "manual",
  firstTurn?: Scores,
  manual?: Scores
): Scores {
  if (mode === "first-turn" && firstTurn) return firstTurn;
  if (mode === "manual" && manual) return manual;
  return CLEAN_BASELINE;
}
