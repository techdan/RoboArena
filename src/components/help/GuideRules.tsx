import { RULES_DETAILS } from "../../lib/setup/rulesChoice";
import type { RulesChoice } from "../../lib/setup/validate";

/** Says whose numbers the Field Guide is showing. */
export function GuideRules({
  rules,
  chosen,
}: {
  readonly rules: RulesChoice;
  /** The room or match on screen plays by these; otherwise they are the usual ones. */
  readonly chosen: boolean;
}) {
  const { name, summary } = RULES_DETAILS[rules];
  return (
    <p className="field-guide-rules">
      <strong>{name} rules</strong> {summary}
      {chosen
        ? null
        : ` New rooms start with these; the host can switch to ${RULES_DETAILS.classic.name}.`}
    </p>
  );
}
