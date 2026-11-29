import { AccountType, type RequestContext } from '@studiq/authz';
import { SeatController } from '@studiq/server/controllers/seat.controller';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type { BillingService } from '@studiq/server/services/billing.service';
import type { SeatService } from '@studiq/server/services/seat.service';
import type { SubscriptionPlanService } from '@studiq/server/services/subscription-plan.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';

function createMockService() {
  return {
    listPools: vi.fn(),
    addPool: vi.fn(),
    previewPoolQuantity: vi.fn(),
    changePoolQuantity: vi.fn(),
    listAssignments: vi.fn(),
    assignSeat: vi.fn(),
    unassignSeat: vi.fn(),
  };
}

function createMockPlanService() {
  return {
    listLicencePlans: vi.fn(),
  };
}

function createMockBilling() {
  return {
    startPoolCheckout: vi.fn(),
  };
}

let mockService: ReturnType<typeof createMockService>;
let mockPlanService: ReturnType<typeof createMockPlanService>;
let mockBilling: ReturnType<typeof createMockBilling>;
let controller: SeatController;
const mockCtx: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.EDUCATOR,
  orgRoleId: 'role-admin',
  activeOrgId: 'org-1',
  url: '',
  method: 'GET',
  groupIds: [],
  // The Admin role's seat and billing keys; the refusal cases below replace
  // this map.
  permissionScopes: { 'org.seat.manage': 'organization', 'org.billing.manage': 'organization' },
};

/** The seeded Member role: in the org, no `org.*` key. */
const memberCtx: RequestContext = {
  ...mockCtx,
  accountType: AccountType.STUDENT,
  orgRoleId: 'role-member',
  permissionScopes: {},
};

/** A seat manager without the billing key: reads and assigns, never money. */
const seatOnlyCtx: RequestContext = {
  ...mockCtx,
  permissionScopes: { 'org.seat.manage': 'organization' },
};

describe('SeatController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockService = createMockService();
    mockPlanService = createMockPlanService();
    mockBilling = createMockBilling();
    controller = new SeatController(
      asService<SeatService>(mockService),
      asService<SubscriptionPlanService>(mockPlanService),
      asService<Pick<BillingService, 'startPoolCheckout'>>(mockBilling),
    );
  });

  describe('listLicencePlans', () => {
    it('returns the licence plans', async () => {
      mockPlanService.listLicencePlans.mockResolvedValueOnce({
        success: true,
        data: [{ key: 'ai_lite', name: 'StudiQ AI Lite' }],
      });
      const response = await controller.listLicencePlans(mockCtx);
      expect(response).toMatchObject({
        success: true,
        data: [{ key: 'ai_lite', name: 'StudiQ AI Lite' }],
      });
    });
    it('returns error on failure', async () => {
      mockPlanService.listLicencePlans.mockResolvedValueOnce({
        success: false,
        error: 'INTERNAL_SERVER',
      });
      const response = await controller.listLicencePlans(mockCtx);
      expect(response.success).toBe(false);
    });
  });

  describe('listPools', () => {
    it('returns pools', async () => {
      mockService.listPools.mockResolvedValueOnce({ success: true, data: [] });
      const response = await controller.listPools(mockCtx);
      expect(response.success).toBe(true);
    });
    it('returns error on failure', async () => {
      mockService.listPools.mockResolvedValueOnce({ success: false, error: 'INTERNAL_SERVER' });
      const response = await controller.listPools(mockCtx);
      expect(response.success).toBe(false);
    });
  });

  describe('createPool', () => {
    it('creates a pool and returns 201', async () => {
      mockService.addPool.mockResolvedValueOnce({
        success: true,
        data: { id: 'p-1', planKey: 'pro', total: 10, assigned: 0 },
      });
      const response = await controller.createPool(mockCtx, {
        planKey: 'pro',
        quantity: 10,
      });
      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
    });
    it('refuses a seat manager without org.billing.manage (#1511 PR4)', async () => {
      await expect(
        controller.createPool(seatOnlyCtx, { planKey: 'pro', quantity: 1 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
      expect(mockService.addPool).not.toHaveBeenCalled();
    });
    it('returns 422 on invalid body', async () => {
      const response = await controller.createPool(mockCtx, { planKey: '' });
      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });
    it('returns 422 when quantity exceeds the int4 range (#266)', async () => {
      const response = await controller.createPool(mockCtx, {
        planKey: 'campus',
        quantity: 99_999_999_999,
      });
      expect(response.success).toBe(false);
      if (response.success) return;
      expect(response.statusCode).toBe(422);
      expect(response.error).toBe('UNPROCESSABLE_ENTITY');
      expect(response.details?.[0]?.message).toBe(ValidationErrorCode.TOO_BIG);
      expect(response.details?.[0]?.path).toEqual(['quantity']);
    });
    it('forwards service details for the sum guard', async () => {
      mockService.addPool.mockResolvedValueOnce({
        success: false,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', message: ValidationErrorCode.TOO_BIG, path: ['quantity'] }],
      });
      const response = await controller.createPool(mockCtx, {
        planKey: 'campus',
        quantity: 2_147_483_647,
      });
      expect(response.success).toBe(false);
      if (response.success) return;
      expect(response.statusCode).toBe(422);
      expect(response.details?.[0]?.path).toEqual(['quantity']);
    });
  });

  describe('startPoolCheckout', () => {
    const billingCtx: RequestContext = {
      ...mockCtx,
      permissionScopes: {
        'org.seat.manage': 'organization',
        'org.billing.manage': 'organization',
      },
    };

    // The billing dependency answers success, so a wrong permission shows up
    // as a 200 that fails the 403 assertion instead of a `TypeError`.
    beforeEach(() => {
      mockBilling.startPoolCheckout.mockResolvedValue({
        success: true,
        data: { url: 'https://checkout.test/cs_1', sessionId: 'cs_1' },
      });
    });

    it('starts the pool checkout for a billing manager', async () => {
      mockBilling.startPoolCheckout.mockResolvedValueOnce({
        success: true,
        data: { url: 'https://checkout.test/cs_1', sessionId: 'cs_1' },
      });

      const response = await controller.startPoolCheckout(billingCtx, {
        planKey: 'ai_lite',
        quantity: 3,
        locale: 'en',
      });

      expect(response).toMatchObject({
        success: true,
        data: { url: 'https://checkout.test/cs_1' },
      });
      expect(mockBilling.startPoolCheckout).toHaveBeenCalledWith(billingCtx, 'ai_lite', 3, 'en');
    });

    it('refuses org.seat.manage alone: buying seats changes money', async () => {
      await expect(
        controller.startPoolCheckout(seatOnlyCtx, { planKey: 'ai_lite', quantity: 3 }),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(mockBilling.startPoolCheckout).not.toHaveBeenCalled();
    });

    it.each([
      ['a missing plan key', { quantity: 3 }],
      ['a zero seat count', { planKey: 'ai_lite', quantity: 0 }],
      ['a negative seat count', { planKey: 'ai_lite', quantity: -1 }],
      ['a fractional seat count', { planKey: 'ai_lite', quantity: 1.5 }],
      ['an int4 overflow', { planKey: 'ai_lite', quantity: 99_999_999_999 }],
    ])('returns 422 for %s', async (_label, body) => {
      const response = await controller.startPoolCheckout(billingCtx, body);

      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
      expect(mockBilling.startPoolCheckout).not.toHaveBeenCalled();
    });

    it('forwards a service failure', async () => {
      mockBilling.startPoolCheckout.mockResolvedValueOnce({
        success: false,
        error: 'CONFLICT',
      });

      const response = await controller.startPoolCheckout(billingCtx, {
        planKey: 'ai_lite',
        quantity: 3,
      });

      expect(response).toMatchObject({ success: false, statusCode: 409, error: 'CONFLICT' });
    });
  });

  describe('pool quantity change', () => {
    // The money gate: changing the paid seat count needs `org.billing.manage`,
    // while `org.seat.manage` alone still reads the pool list.
    const billingCtx: RequestContext = {
      ...mockCtx,
      permissionScopes: {
        'org.seat.manage': 'organization',
        'org.billing.manage': 'organization',
      },
    };

    beforeEach(() => {
      mockService.previewPoolQuantity.mockResolvedValue({
        success: true,
        data: { amountDue: 0, currency: 'PLN' },
      });
      mockService.changePoolQuantity.mockResolvedValue({
        success: true,
        data: { status: 'applied' },
      });
    });

    it('previews a change for a billing manager', async () => {
      const response = await controller.previewPoolQuantity(billingCtx, 'pool-1', { total: 3 });

      expect(response).toMatchObject({ success: true, data: { amountDue: 0 } });
      expect(mockService.previewPoolQuantity).toHaveBeenCalledWith(billingCtx, 'pool-1', {
        total: 3,
      });
    });

    it('carries the requested Checkout locale to the service', async () => {
      await controller.changePoolQuantity(billingCtx, 'pool-1', { total: 3, locale: 'en' });

      expect(mockService.changePoolQuantity).toHaveBeenCalledWith(billingCtx, 'pool-1', {
        total: 3,
        locale: 'en',
      });
    });

    it('applies a change for a billing manager', async () => {
      const response = await controller.changePoolQuantity(billingCtx, 'pool-1', { total: 3 });

      expect(response).toMatchObject({ success: true, data: { status: 'applied' } });
      expect(mockService.changePoolQuantity).toHaveBeenCalledWith(billingCtx, 'pool-1', {
        total: 3,
      });
    });

    it.each([
      ['preview', () => controller.previewPoolQuantity(seatOnlyCtx, 'pool-1', { total: 3 })],
      ['apply', () => controller.changePoolQuantity(seatOnlyCtx, 'pool-1', { total: 3 })],
    ])('refuses %s for a seat manager without org.billing.manage', async (_label, call) => {
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
      expect(mockService.previewPoolQuantity).not.toHaveBeenCalled();
      expect(mockService.changePoolQuantity).not.toHaveBeenCalled();
    });

    it('still answers the pool read for a seat manager', async () => {
      mockService.listPools.mockResolvedValueOnce({ success: true, data: [] });

      const response = await controller.listPools(seatOnlyCtx);

      expect(response.success).toBe(true);
    });

    it.each([
      ['a missing total', {}],
      ['a zero total', { total: 0 }],
      ['a negative total', { total: -1 }],
      ['a fractional total', { total: 1.5 }],
      ['an int4 overflow', { total: 99_999_999_999 }],
    ])('returns 422 for %s and never reaches the service', async (_label, body) => {
      const preview = await controller.previewPoolQuantity(billingCtx, 'pool-1', body);
      const apply = await controller.changePoolQuantity(billingCtx, 'pool-1', body);

      expect(preview).toMatchObject({ success: false, statusCode: 422 });
      expect(apply).toMatchObject({ success: false, statusCode: 422 });
      expect(mockService.previewPoolQuantity).not.toHaveBeenCalled();
      expect(mockService.changePoolQuantity).not.toHaveBeenCalled();
    });

    it('forwards a service refusal with its field details', async () => {
      mockService.changePoolQuantity.mockResolvedValueOnce({
        success: false,
        error: 'UNPROCESSABLE_ENTITY',
        details: [{ code: 'custom', message: ValidationErrorCode.TOO_SMALL, path: ['total'] }],
      });

      const response = await controller.changePoolQuantity(billingCtx, 'pool-1', { total: 1 });

      expect(response.success).toBe(false);
      if (response.success) return;
      expect(response.statusCode).toBe(422);
      expect(response.details?.[0]?.path).toEqual(['total']);
    });
  });

  describe('listAssignments', () => {
    it('returns assignments', async () => {
      mockService.listAssignments.mockResolvedValueOnce({ success: true, data: [] });
      const response = await controller.listAssignments(mockCtx);
      expect(response.success).toBe(true);
    });
  });

  describe('assignSeat', () => {
    it('assigns a seat', async () => {
      mockService.assignSeat.mockResolvedValueOnce({ success: true, data: { id: 'a-1' } });
      const response = await controller.assignSeat(mockCtx, {
        userId: '550e8400-e29b-41d4-a716-446655440000',
        poolId: '550e8400-e29b-41d4-a716-446655440001',
      });
      expect(response.success).toBe(true);
      expect(response.statusCode).toBe(201);
    });
    it('returns 422 on invalid body', async () => {
      const response = await controller.assignSeat(mockCtx, { userId: 'bad' });
      expect(response.success).toBe(false);
      expect(response.statusCode).toBe(422);
    });
  });

  describe('unassignSeat', () => {
    it('unassigns a seat', async () => {
      mockService.unassignSeat.mockResolvedValueOnce({ success: true, data: undefined });
      const response = await controller.unassignSeat(mockCtx, 'assignment-1');
      expect(response.success).toBe(true);
    });
    it('returns error on failure', async () => {
      mockService.unassignSeat.mockResolvedValueOnce({ success: false, error: 'NOT_FOUND' });
      const response = await controller.unassignSeat(mockCtx, 'nonexistent');
      expect(response.success).toBe(false);
    });
  });

  describe('org.seat.manage', () => {
    // One capability for the whole `/manage/seats` surface (ADR-0015 §4.1/§7):
    // the reads the page renders and every write. A Member-role holder is
    // refused on each, and the service is never reached.
    //
    // Every dependency answers success, so a wrong permission shows up as a
    // 200/201 body that fails the 403 assertion instead of a `TypeError` from
    // an undefined service result.
    beforeEach(() => {
      mockService.listPools.mockResolvedValue({ success: true, data: [] });
      mockPlanService.listLicencePlans.mockResolvedValue({ success: true, data: [] });
      mockService.addPool.mockResolvedValue({
        success: true,
        data: { id: 'p-1', planKey: 'ai_lite', total: 1, assigned: 0 },
      });
      mockBilling.startPoolCheckout.mockResolvedValue({
        success: true,
        data: { url: 'https://checkout.test/cs_1', sessionId: 'cs_1' },
      });
      mockService.previewPoolQuantity.mockResolvedValue({
        success: true,
        data: { amountDue: 0, currency: 'PLN' },
      });
      mockService.changePoolQuantity.mockResolvedValue({
        success: true,
        data: { status: 'applied' },
      });
      mockService.listAssignments.mockResolvedValue({ success: true, data: [] });
      mockService.assignSeat.mockResolvedValue({ success: true, data: { id: 'a-1' } });
      mockService.unassignSeat.mockResolvedValue({ success: true, data: undefined });
    });

    const calls = {
      listPools: () => controller.listPools(memberCtx),
      listLicencePlans: () => controller.listLicencePlans(memberCtx),
      createPool: () => controller.createPool(memberCtx, { planKey: 'pro', quantity: 1 }),
      startPoolCheckout: () =>
        controller.startPoolCheckout(memberCtx, { planKey: 'ai_lite', quantity: 1 }),
      previewPoolQuantity: () => controller.previewPoolQuantity(memberCtx, 'pool-1', { total: 1 }),
      changePoolQuantity: () => controller.changePoolQuantity(memberCtx, 'pool-1', { total: 1 }),
      listAssignments: () => controller.listAssignments(memberCtx),
      assignSeat: () =>
        controller.assignSeat(memberCtx, {
          userId: '550e8400-e29b-41d4-a716-446655440000',
          poolId: '550e8400-e29b-41d4-a716-446655440001',
        }),
      unassignSeat: () => controller.unassignSeat(memberCtx, 'assignment-1'),
    };

    it.each(Object.entries(calls))(
      '%s refuses a caller without org.seat.manage',
      async (_method, call) => {
        await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
        expect(mockService.listPools).not.toHaveBeenCalled();
        expect(mockPlanService.listLicencePlans).not.toHaveBeenCalled();
        expect(mockService.addPool).not.toHaveBeenCalled();
        expect(mockBilling.startPoolCheckout).not.toHaveBeenCalled();
        expect(mockService.previewPoolQuantity).not.toHaveBeenCalled();
        expect(mockService.changePoolQuantity).not.toHaveBeenCalled();
        expect(mockService.listAssignments).not.toHaveBeenCalled();
        expect(mockService.assignSeat).not.toHaveBeenCalled();
        expect(mockService.unassignSeat).not.toHaveBeenCalled();
      },
    );

    it('refuses a caller with no active org', async () => {
      await expect(
        controller.listPools({
          ...mockCtx,
          activeOrgId: null,
          orgRoleId: null,
          permissionScopes: {},
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(mockService.listPools).not.toHaveBeenCalled();
    });

    it('gates before the body is validated', async () => {
      // A 422 here would mean the schema ran before the gate; the refusal must
      // not depend on what an unauthorised caller sent.
      await expect(
        controller.createPool(memberCtx, { planKey: '', quantity: -1 }),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(mockService.addPool).not.toHaveBeenCalled();
    });
  });
});
