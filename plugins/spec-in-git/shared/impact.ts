import { z } from "zod";
import { impacts, issueKey } from "./types";

function identifiers(pattern: RegExp, label: string) {
  return z
    .array(z.string().max(128).regex(pattern, `Invalid ${label}`))
    .min(1, `Include at least one ${label}`)
    .max(50)
    .refine(
      (values) => new Set(values).size === values.length,
      `Duplicate ${label}`
    );
}

export const cpKey = /^CP-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

/** Single-line tokens only. Never interpolate free-form proposal text into trailers. */
export const impactSchema = z.strictObject({
  requirements: identifiers(
    /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/,
    "requirement ID"
  ),
  components: identifiers(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "component"),
  semver: z.enum(impacts),
  uiImpact: z.boolean({ error: "Choose whether this change affects UI/UX" }),
  featureFlag: z
    .string()
    .max(128)
    .regex(/^[a-zA-Z][\w.-]*$/, "Invalid feature flag")
    .optional(),
  dependsOn: identifiers(cpKey, "proposal ID").optional(),
  additionalIssues: identifiers(issueKey, "Linear issue").optional(),
});

/** Keep pre-classification drafts editable without assuming a negative answer. */
export const savedImpactSchema = impactSchema.partial({ uiImpact: true });
