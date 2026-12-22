import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  CreateOrganizationSchema,
  OrganizationIdParamsSchema,
  UpdateOrganizationSchema,
} from '@studiq/server/models/organization.model';
import { describe, expect, it } from 'vitest';

describe('CreateOrganizationSchema', () => {
  it('passes with valid input', () => {
    const result = CreateOrganizationSchema.safeParse({
      name: 'Test University',
    });
    expect(result.success).toBe(true);
  });

  it('fails when name is too short', () => {
    const result = CreateOrganizationSchema.safeParse({
      name: 'AB',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_SHORT);
    }
  });

  it('fails when name is missing', () => {
    const result = CreateOrganizationSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.REQUIRED);
    }
  });
});

describe('UpdateOrganizationSchema', () => {
  it('passes with valid name update', () => {
    const result = UpdateOrganizationSchema.safeParse({ name: 'Updated University' });
    expect(result.success).toBe(true);
  });

  it('passes with valid branding fields', () => {
    const logo = UpdateOrganizationSchema.safeParse({
      logoUrl: 'https://cdn.example.com/logo.png',
    });
    expect(logo.success).toBe(true);

    const color = UpdateOrganizationSchema.safeParse({ brandColor: '#FF6600' });
    expect(color.success).toBe(true);
  });

  it('rejects a brandColor that is not a 6-digit hex color', () => {
    for (const bad of ['FF6600', '#FF660', '#GGGGGG', 'red']) {
      const result = UpdateOrganizationSchema.safeParse({ brandColor: bad });
      expect(result.success).toBe(false);
    }
  });

  it('accepts nullable palette seeds and the scheme enum', () => {
    const result = UpdateOrganizationSchema.safeParse({
      brandColor: null,
      brandBackgroundColor: '#102030',
      brandAccentColor: null,
      brandScheme: 'system',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a brandScheme outside the allowed values', () => {
    const result = UpdateOrganizationSchema.safeParse({ brandScheme: 'auto' });
    expect(result.success).toBe(false);
  });

  it('rejects a malformed background or accent colour', () => {
    for (const body of [{ brandBackgroundColor: '#12345' }, { brandAccentColor: 'lime' }]) {
      expect(UpdateOrganizationSchema.safeParse(body).success).toBe(false);
    }
  });

  it('rejects a malformed logoUrl', () => {
    const result = UpdateOrganizationSchema.safeParse({ logoUrl: 'not-a-url' });
    expect(result.success).toBe(false);
  });

  it('passes with empty object (all optional)', () => {
    const result = UpdateOrganizationSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it('fails when name is too short', () => {
    const result = UpdateOrganizationSchema.safeParse({ name: 'AB' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_SHORT);
    }
  });
});

describe('OrganizationIdParamsSchema', () => {
  it('passes with valid UUID', () => {
    const result = OrganizationIdParamsSchema.safeParse({
      id: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.success).toBe(true);
  });

  it('fails with invalid UUID format', () => {
    const result = OrganizationIdParamsSchema.safeParse({ id: 'not-a-uuid' });
    expect(result.success).toBe(false);
  });

  it('fails when id is missing', () => {
    const result = OrganizationIdParamsSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('fails when id is empty string', () => {
    const result = OrganizationIdParamsSchema.safeParse({ id: '' });
    expect(result.success).toBe(false);
  });
});
