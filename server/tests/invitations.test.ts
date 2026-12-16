/**
 * Invitation lifecycle: a revoked invitation must never be acceptable.
 *
 * Revoking an admin invitation used to be cosmetic: acceptInvitation checked
 * acceptedAt but not revokedAt, so the link still granted admin membership.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestContext, seedTenant, TEST_PASSWORD, type TestContext } from './harness.js';

let context: TestContext;

beforeAll(async () => {
  context = await createTestContext();
});

afterAll(async () => {
  await context.close();
});

describe('invitation lifecycle', () => {
  it('refuses a revoked invitation', async () => {
    const owner = await seedTenant(context, {
      email: 'inv-owner@test.local',
      organizationName: 'Invitation Tenant',
    });

    const invitation = await context.services.organizations.invite({
      organizationId: owner.organization.id,
      email: 'revoked-admin@test.local',
      role: 'admin',
      invitedBy: owner.user.id,
      actorRole: 'owner',
    });

    await context.services.organizations.revokeInvitation(
      owner.organization.id,
      invitation.invitationId,
      owner.user.id,
    );

    const { user } = await context.services.auth.register({
      email: 'revoked-admin@test.local',
      password: TEST_PASSWORD,
      displayName: 'Revoked Admin',
    });

    await expect(
      context.services.organizations.acceptInvitation(invitation.token, user.id),
    ).rejects.toThrow(/invalid or has already been used/);
  });
});
