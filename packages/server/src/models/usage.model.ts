import { LIMIT_KEYS } from '@studiq/authz';
import { registry, z } from '@studiq/server/lib/zod';

export const UsageRowSchema = registry.register(
  'UsageRow',
  z.object({
    key: z.enum(LIMIT_KEYS),
    scope: z.enum(['user', 'org']),
    used: z.number().int(),
    /** `-1` is unlimited. */
    limit: z.number().int(),
    source: z.enum(['seat', 'org', 'personal']),
    resetsAt: z.string().nullable(),
  }),
);

export type UsageRow = z.infer<typeof UsageRowSchema>;
