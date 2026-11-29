import { z } from 'zod';

export const MAX_RULE_BYTES = 8 * 1024;

export const OPS = ['>', '>=', '<', '<=', '=', '!=', 'in'] as const;

const NUMERIC_OPS: string[] = ['>', '>=', '<', '<='];
const isNumeric = (v: unknown): boolean =>
  (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

export const ConditionSchema = z
  .object({
    fieldId: z.string().min(1),
    fieldName: z.string().min(1),
    op: z.enum(OPS),
    value: z.union([z.number(), z.string(), z.array(z.string())]),
  })
  .superRefine((c, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['value'] });
    if (NUMERIC_OPS.includes(c.op)) {
      if (!isNumeric(c.value)) bad(`op '${c.op}' requires a number`);
    } else if (c.op === 'in') {
      if (!Array.isArray(c.value) || c.value.length === 0) bad("op 'in' requires a non-empty array");
    } else if (Array.isArray(c.value)) {
      bad(`op '${c.op}' requires a single value, not an array`);
    }
  })
  .transform((c) => (NUMERIC_OPS.includes(c.op) ? { ...c, value: Number(c.value) } : c));

export const RuleSchema = z
  .object({
    id: z.string().min(1),
    policyId: z.string().min(1),
    version: z.number().int().nonnegative(),
    status: z.enum(['draft', 'active', 'staged', 'retired']),
    sentenceIds: z.array(z.string()),
    scope: z.object({
      projectKey: z.string().min(1),
      issueTypeOrRequestType: z.string().optional(),
      transitionId: z.string().min(1),
      transitionName: z.string().min(1),
      /** Destination status of the governed transition: the validator payload carries only from/to status ids. */
      toStatusId: z.string().min(1),
    }),
    conditions: z.array(ConditionSchema),
    exceptions: z.array(ConditionSchema),
    requirement: z.object({
      type: z.literal('approval'),
      group: z.string().min(1),
      minCount: z.number().int().min(1),
      timing: z.literal('before_transition'),
    }),
  })
  .refine((r) => Buffer.byteLength(JSON.stringify(r), 'utf8') <= MAX_RULE_BYTES, {
    message: `Rule JSON exceeds ${MAX_RULE_BYTES} bytes`,
  });

export type Rule = z.infer<typeof RuleSchema>;
export type Condition = z.infer<typeof ConditionSchema>;

export type Evidence = {
  fields: Record<string, unknown>;
  approvals: {
    accountId: string;
    displayName: string;
    groups: string[];
    at: string;
    decision: 'approved' | 'declined';
  }[];
  requesterAccountId: string;
  transitionAt: string;
};
