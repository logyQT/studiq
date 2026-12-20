import { expect } from '@playwright/test';
import { createTypedServiceClient } from '#test/integration/test-utils';

/**
 * Empties a roster as fixture setup. The roster endpoint refuses a save that leaves out the
 * caller's own row (#1773), and the creator of a group is on it, so no API caller can do this.
 */
export async function clearRoster(groupId: string): Promise<void> {
  const { error } = await createTypedServiceClient()
    .from('group_members')
    .delete()
    .eq('group_id', groupId);
  expect(error).toBeNull();
}
