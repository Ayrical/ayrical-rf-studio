import {
  assertPmpEvaluationInput,
  PMP_EVALUATION_INPUT_SCHEMA,
  type PmpEvaluationInput,
} from "@ayrical-rf/project-core";
import { z } from "zod/v4";

export const pmpEvaluationInputSchema = z
  .fromJSONSchema(PMP_EVALUATION_INPUT_SCHEMA)
  .superRefine((value, context) => {
    try {
      assertPmpEvaluationInput(value);
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "Invalid PMP snapshot",
      });
    }
  }) as z.ZodType<PmpEvaluationInput>;
