import type { RequestContext } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import type { CreateClassroomInput } from '@studiq/server/models/classroom.model';
import {
  type OrganizationService,
  organizationService,
} from '@studiq/server/services/organization.service';

/**
 * The class-creation service used by the organization creation API
 * (ADR-0016 §0, §4.6).
 *
 * It used to create the organization and the org Admin only, so a "classroom"
 * had no default group and no `teacher` membership, while `/api/v1/organization`
 * produced a space with both. One creation path now serves the API and the
 * first-run shell: `OrganizationService.createAndJoinForUser` inserts the
 * default group and the creator as its teacher. The type field is preserved
 * because the API caller reads the returned org id.
 */
export class ClassroomService {
  constructor(
    private organizations: Pick<OrganizationService, 'createAndJoinForUser'> = organizationService,
  ) {}

  async create(
    ctx: RequestContext,
    data: CreateClassroomInput,
  ): Promise<ServiceResult<Record<string, unknown>>> {
    return this.organizations.createAndJoinForUser(ctx.userId, { name: data.name });
  }
}

export const classroomService = wrapService(new ClassroomService(), 'classroom.service');
