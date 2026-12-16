import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { getApps, initializeApp } from "firebase-admin/app";
import { getDataConnect } from "firebase-admin/data-connect";
import { pricingForCircle } from "../../lib/circle-pricing.ts";

assert.ok(
  /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(
    process.env.DATA_CONNECT_EMULATOR_HOST ?? "",
  ),
  "Circle database tests require an explicit loopback Data Connect emulator.",
);

const app =
  getApps().find((candidate) => candidate.name === "circle-engine-e2e") ??
  initializeApp({ projectId: "bond-circle" }, "circle-engine-e2e");
const dataConnect = getDataConnect(
  {
    location: "europe-west2",
    serviceId: "bondcircle-service",
    connector: "bondcircle",
  },
  app,
);

function pricingVariables(type, tier, memberLimit) {
  const plan = pricingForCircle(type, tier);
  return {
    pricingPlan: tier,
    memberLimit,
    planMemberLimit: plan.memberLimit,
    activationPrice: plan.priceMinor / 100,
    activationPriceMinor: plan.priceMinor,
    pricingModelVersion: "model_specific_v1",
    pricingPlanDefinitionId: plan.id,
    activationStatus:
      tier === "trial" ? "pending_trial_claim" : "pending_payment",
    coAdminLimit: plan.coAdminLimit,
    asoEbiTierLimit: plan.asoEbiTierLimit,
    entitlements: JSON.stringify([...plan.entitlements]),
    inclusions: JSON.stringify(plan.inclusions),
    exclusions: JSON.stringify(plan.exclusions),
    pricingEffectiveAt: "2026-08-02T00:00:00.000Z",
  };
}

async function createPricedDraft(creatorId, name, type, tier, memberLimit) {
  const timestamp = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name,
      type,
      description: "Model-specific pricing E2E verification.",
      targetAmount: 100000,
      ...pricingVariables(type, tier, memberLimit),
      deadline: "2026-12-31",
      eventDate: null,
      visibility: "private",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  return created.data.circle_insert.id;
}

test("one concurrent first-circle trial succeeds and the other remains a draft", async () => {
  const creatorId = `pricing-trial-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Pricing Trial Creator",
    email: `${creatorId}@example.test`,
  });
  const firstCircleId = await createPricedDraft(
    creatorId,
    "First trial candidate",
    "gift",
    "trial",
    3,
  );
  const secondCircleId = await createPricedDraft(
    creatorId,
    "Second trial candidate",
    "support",
    "trial",
    3,
  );
  const claims = await Promise.allSettled(
    [
      [firstCircleId, "gift", "gift_trial_v1_2026_08_02"],
      [secondCircleId, "support", "support_trial_v1_2026_08_02"],
    ].map(([circleId, circleType, planDefinitionId]) =>
      dataConnect.executeMutation("ClaimTrialAndPublishCircle", {
        activationId: randomUUID(),
        creatorId,
        circleId,
        circleEntityId: circleId,
        planDefinitionId,
        circleType,
        activatedAt: new Date().toISOString(),
      }),
    ),
  );
  assert.equal(claims.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(claims.filter(({ status }) => status === "rejected").length, 1);
  const states = await Promise.all(
    [firstCircleId, secondCircleId].map((circleId) =>
      dataConnect.executeQuery("GetCirclePricingState", { circleId }),
    ),
  );
  assert.deepEqual(states.map(({ data }) => data.circle.status).sort(), [
    "draft",
    "published",
  ]);
});

test("payment: paid activation and upgrade preserve exact historical prices", async () => {
  const creatorId = `pricing-paid-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Pricing Paid Creator",
    email: `${creatorId}@example.test`,
  });
  const circleId = await createPricedDraft(
    creatorId,
    "Paid activation circle",
    "gift",
    "starter",
    10,
  );
  // Seed the target definition through the same versioned catalogue upsert
  // used by normal draft creation.
  await createPricedDraft(
    creatorId,
    "Standard catalogue seed",
    "gift",
    "standard",
    30,
  );

  const paidActivationId = randomUUID();
  await dataConnect.executeMutation("CreateCircleActivationAttempt", {
    activationId: paidActivationId,
    circleId,
    creatorId,
    planDefinitionId: "gift_starter_v1_2026_08_02",
    activationType: "paid",
    circleType: "gift",
    tier: "starter",
    listPriceMinor: 150000,
    amountDueMinor: 150000,
    provider: "e2e_verified_provider",
    providerReference: `e2e-${paidActivationId}`,
    previousActivationId: null,
    createdAt: new Date().toISOString(),
  });
  const paidCompletion = {
    activationId: paidActivationId,
    circleId,
    creatorId,
    pricePaidMinor: 150000,
    activatedAt: new Date().toISOString(),
  };
  await assert.rejects(
    dataConnect.executeMutation("CompletePaidCircleActivation", {
      ...paidCompletion,
      pricePaidMinor: 150001,
    }),
  );
  const concurrentSettlements = await Promise.allSettled([
    dataConnect.executeMutation("CompletePaidCircleActivation", paidCompletion),
    dataConnect.executeMutation("CompletePaidCircleActivation", paidCompletion),
  ]);
  assert.equal(
    concurrentSettlements.filter(({ status }) => status === "fulfilled").length,
    1,
  );
  assert.equal(
    concurrentSettlements.filter(({ status }) => status === "rejected").length,
    1,
  );

  const upgradeActivationId = randomUUID();
  await dataConnect.executeMutation("CreateCircleActivationAttempt", {
    activationId: upgradeActivationId,
    circleId,
    creatorId,
    planDefinitionId: "gift_standard_v1_2026_08_02",
    activationType: "upgrade",
    circleType: "gift",
    tier: "standard",
    listPriceMinor: 350000,
    amountDueMinor: 200000,
    provider: "e2e_verified_provider",
    providerReference: `e2e-${upgradeActivationId}`,
    previousActivationId: paidActivationId,
    createdAt: new Date().toISOString(),
  });
  const duringUpgrade = await dataConnect.executeQuery(
    "GetCirclePricingState",
    { circleId },
  );
  assert.equal(duringUpgrade.data.circle.activationStatus, "active");
  assert.equal(duringUpgrade.data.circle.pricingPlan, "starter");
  await dataConnect.executeMutation("CompleteCirclePlanUpgrade", {
    activationId: upgradeActivationId,
    circleId,
    creatorId,
    targetPlan: "standard",
    targetPlanDefinitionId: "gift_standard_v1_2026_08_02",
    targetMemberLimit: 30,
    targetActivationPrice: 3500,
    targetActivationPriceMinor: 350000,
    pricePaidMinor: 200000,
    activatedAt: new Date().toISOString(),
  });

  const state = await dataConnect.executeQuery("GetCirclePricingState", {
    circleId,
  });
  await assert.rejects(
    dataConnect.executeMutation("CompletePaidCircleActivation", paidCompletion),
  );
  assert.equal(state.data.circle.pricingPlan, "standard");
  assert.equal(state.data.circle.memberLimit, 30);
  assert.equal(state.data.circle.activationStatus, "active");
  assert.deepEqual(
    state.data.circleActivations
      .map(({ listPriceMinor, amountDueMinor, pricePaidMinor }) => ({
        listPriceMinor,
        amountDueMinor,
        pricePaidMinor,
      }))
      .sort((a, b) => a.listPriceMinor - b.listPriceMinor),
    [
      {
        listPriceMinor: 150000,
        amountDueMinor: 150000,
        pricePaidMinor: 150000,
      },
      {
        listPriceMinor: 350000,
        amountDueMinor: 200000,
        pricePaidMinor: 200000,
      },
    ],
  );
});

test("payment: concurrent checkouts use one lock and a failed upgrade preserves the active plan", async () => {
  const creatorId = `payment-lock-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Payment lock tester",
  });
  const circleId = await createPricedDraft(
    creatorId,
    "Payment lock circle",
    "gift",
    "starter",
    10,
  );
  await createPricedDraft(
    creatorId,
    "Target definition",
    "gift",
    "standard",
    30,
  );
  const attemptInput = (activationId) => ({
    activationId,
    circleId,
    creatorId,
    planDefinitionId: "gift_starter_v1_2026_08_02",
    activationType: "paid",
    circleType: "gift",
    tier: "starter",
    listPriceMinor: 150000,
    amountDueMinor: 150000,
    provider: "e2e_verified_provider",
    providerReference: `e2e-${activationId}`,
    previousActivationId: null,
    createdAt: new Date().toISOString(),
  });
  const attempts = [randomUUID(), randomUUID()];
  const starts = await Promise.allSettled(
    attempts.map((activationId) =>
      dataConnect.executeMutation(
        "CreateCircleActivationAttempt",
        attemptInput(activationId),
      ),
    ),
  );
  assert.equal(starts.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(starts.filter(({ status }) => status === "rejected").length, 1);
  const activationId =
    attempts[starts.findIndex(({ status }) => status === "fulfilled")];
  await dataConnect.executeMutation("CompletePaidCircleActivation", {
    activationId,
    circleId,
    creatorId,
    pricePaidMinor: 150000,
    activatedAt: new Date().toISOString(),
  });
  const upgradeActivationId = randomUUID();
  const upgrade = {
    ...attemptInput(upgradeActivationId),
    planDefinitionId: "gift_standard_v1_2026_08_02",
    activationType: "upgrade",
    tier: "standard",
    listPriceMinor: 350000,
    amountDueMinor: 200000,
    previousActivationId: activationId,
  };
  await dataConnect.executeMutation("CreateCircleActivationAttempt", upgrade);
  await dataConnect.executeMutation("FailCircleActivationAttempt", {
    activationId: upgradeActivationId,
    circleId,
    failureCode: "paystack_failed",
    failedAt: new Date().toISOString(),
  });
  const state = await dataConnect.executeQuery("GetCirclePricingState", {
    circleId,
  });
  assert.equal(state.data.circle.pricingPlan, "starter");
  assert.equal(state.data.circle.activationStatus, "active");
  assert.equal(state.data.circle.memberLimit, 10);
  assert.equal(
    (await dataConnect.executeQuery("GetCirclePaymentCheckout", { circleId }))
      .data.circlePaymentCheckout,
    null,
  );
  await assert.rejects(
    dataConnect.executeMutation("CompleteCirclePlanUpgrade", {
      activationId: upgradeActivationId,
      circleId,
      creatorId,
      targetPlan: "standard",
      targetPlanDefinitionId: "gift_standard_v1_2026_08_02",
      targetMemberLimit: 30,
      targetActivationPrice: 3500,
      targetActivationPriceMinor: 350000,
      pricePaidMinor: 200000,
      activatedAt: new Date().toISOString(),
    }),
  );
  await dataConnect.executeMutation("CreateCircleActivationAttempt", {
    ...upgrade,
    activationId: randomUUID(),
    providerReference: `e2e-${randomUUID()}`,
  });
});

test("a verified payment cannot reopen a cancelled draft", async () => {
  const creatorId = `payment-closed-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Closed payment tester",
  });
  const circleId = await createPricedDraft(
    creatorId,
    "Cancelled checkout",
    "gift",
    "starter",
    10,
  );
  const activationId = randomUUID();
  await dataConnect.executeMutation("CreateCircleActivationAttempt", {
    activationId,
    circleId,
    creatorId,
    planDefinitionId: "gift_starter_v1_2026_08_02",
    activationType: "paid",
    circleType: "gift",
    tier: "starter",
    listPriceMinor: 150000,
    amountDueMinor: 150000,
    provider: "e2e_verified_provider",
    providerReference: `e2e-${activationId}`,
    previousActivationId: null,
    createdAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "draft",
    toStatus: "cancelled",
    updatedAt: new Date().toISOString(),
    completedAt: null,
    retentionDueAt: null,
    archiveAt: null,
    purgeAt: null,
  });
  await assert.rejects(
    dataConnect.executeMutation("CompletePaidCircleActivation", {
      activationId,
      circleId,
      creatorId,
      pricePaidMinor: 150000,
      activatedAt: new Date().toISOString(),
    }),
  );
  const state = await dataConnect.executeQuery("GetCirclePricingState", {
    circleId,
  });
  assert.equal(state.data.circle.status, "cancelled");
  assert.equal(state.data.circleActivations[0].status, "pending");
});

test("Firebase persists owner access, operational telemetry and immutable admin audit", async () => {
  const ownerId = `owner-test-${randomUUID()}`;
  const targetId = `owner-target-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: ownerId,
    displayName: "Owner Operations Test",
    email: `${ownerId}@example.test`,
  });
  await dataConnect.upsert("user", {
    id: targetId,
    displayName: "Owner Target Test",
    email: `${targetId}@example.test`,
  });

  const createdAt = new Date().toISOString();
  await dataConnect.executeMutation("ProvisionOwnerAccount", {
    userId: ownerId,
    displayName: "Owner Operations Test",
    email: `${ownerId}@example.test`,
    createdAt,
  });
  await dataConnect.executeMutation("RecordOperationalEvent", {
    category: "upload",
    eventType: "receipt",
    outcome: "failed",
    reasonCode: "format_rejected",
    circleId: null,
    createdAt,
  });
  await dataConnect.executeMutation("RecordOwnerAdminAudit", {
    actorId: ownerId,
    action: "user_account_lookup",
    targetType: "user",
    targetId,
    purpose: "security",
    outcome: "succeeded",
    metadata: '{"found":true}',
    createdAt,
  });

  const owner = await dataConnect.executeQuery("GetOwnerAdministrator", {
    userId: ownerId,
  });
  assert.equal(owner.data.ownerAdministrators[0].role, "owner");
  assert.equal(owner.data.ownerAdministrators[0].status, "active");

  const overview = await dataConnect.executeQuery("GetOwnerPlatformOverview");
  assert.ok(
    overview.data.uploadOutcomes.some(
      (entry) => entry.outcome === "failed" && entry._count >= 1,
    ),
  );
  assert.ok(
    overview.data.recentAdminActions.some(
      (entry) =>
        entry.actor.id === ownerId &&
        entry.action === "user_account_lookup" &&
        entry.purpose === "security",
    ),
  );

  await dataConnect.executeMutation("SuspendOwnerTargetUser", {
    userId: targetId,
    reasonCode: "abuse",
    suspendedAt: new Date().toISOString(),
  });
  const target = await dataConnect.executeQuery("GetUserAccountStatus", {
    userId: targetId,
  });
  assert.equal(target.data.user.accountStatus, "suspended");
});

test("Firebase persists a draft, creator membership, transitions, and audit history atomically", async () => {
  const creatorId = `circle-test-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Circle Engine Test",
    email: `${creatorId}@example.test`,
  });

  const timestamp = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Firebase Engine Test",
      type: "gift",
      description: "Persistent Milestone 5 verification.",
      targetAmount: 50000,
      ...pricingVariables("gift", "trial", 3),
      deadline: "2026-09-30",
      eventDate: null,
      visibility: "private",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  const circleId = created.data.circle_insert.id;

  const draft = await dataConnect.executeQuery("GetCircleEngineRecord", {
    circleId,
  });
  assert.equal(draft.data.circle.status, "draft");
  assert.equal(draft.data.circle.pricingPlan, "trial");
  assert.equal(draft.data.circle.memberLimit, 3);
  assert.deepEqual(
    draft.data.circleMemberships.map(({ role, user }) => ({
      role,
      userId: user.id,
    })),
    [{ role: "creator", userId: creatorId }],
  );

  const publishedAt = new Date().toISOString();
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "draft",
    toStatus: "published",
    updatedAt: publishedAt,
    completedAt: null,
    archiveAt: null,
    purgeAt: null,
  });

  const published = await dataConnect.executeQuery("GetCircleEngineRecord", {
    circleId,
  });
  assert.equal(published.data.circle.status, "published");

  const audits = await dataConnect.executeQuery("GetCircleAuditEntries", {
    circleId,
  });
  assert.deepEqual(
    audits.data.circleAuditEntries.map((entry) => entry.action),
    ["draft_created", "status_changed"],
  );
});

test("Firebase persists an active Gift Circle, its allocation, image path, and member-ring status", async () => {
  const creatorId = `gift-test-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Gift Circle Creator",
    email: `${creatorId}@example.test`,
  });

  const timestamp = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Ada's Birthday Gift",
      type: "gift",
      description: "A complete Gift Circle persistence check.",
      targetAmount: 300000,
      ...pricingVariables("gift", "trial", 3),
      deadline: "2026-08-30",
      eventDate: null,
      visibility: "private",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  const circleId = created.data.circle_insert.id;
  const imageStoragePath = `circles/${circleId}/gift/gift.png`;

  await dataConnect.executeMutation("ConfigureGiftCircle", {
    circleId,
    actorId: creatorId,
    giftTitle: "Premium Blender",
    contributionMode: "equal",
    paymentBankName: "Bond Test Bank",
    paymentAccountName: "Gift Circle Creator",
    paymentAccountNumber: "0123456789",
    imageUrl: `/api/circles/${circleId}/gift-image`,
    imageStoragePath,
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("SetGiftMemberAllocation", {
    circleId,
    memberId: creatorId,
    expectedAmount: 300000,
    contributionStatus: "joined",
  });
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "draft",
    toStatus: "published",
    updatedAt: new Date().toISOString(),
    completedAt: null,
    archiveAt: null,
    purgeAt: null,
  });
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "published",
    toStatus: "active",
    updatedAt: new Date().toISOString(),
    completedAt: null,
    archiveAt: null,
    purgeAt: null,
  });

  const detail = await dataConnect.executeQuery("GetGiftCircleDetail", {
    circleId,
  });
  assert.equal(detail.data.circle.giftTitle, "Premium Blender");
  assert.equal(detail.data.circle.contributionMode, "equal");
  assert.equal(detail.data.circle.imageStoragePath, imageStoragePath);
  assert.equal(detail.data.circle.status, "active");
  assert.deepEqual(
    detail.data.circleMemberships.map((membership) => ({
      userId: membership.user.id,
      status: membership.contributionStatus,
      expectedAmount: membership.expectedAmount,
    })),
    [
      {
        userId: creatorId,
        status: "joined",
        expectedAmount: 300000,
      },
    ],
  );
});

test("Firebase persists an event-neutral Aso-Ebi Circle with custom tiers, selection and fulfilment", async () => {
  const creatorId = `aso-ebi-test-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Aso-Ebi Organizer",
    email: `${creatorId}@example.test`,
  });
  const timestamp = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Thanksgiving Celebration",
      type: "aso-ebi",
      description: "Event-neutral Aso-Ebi persistence verification.",
      targetAmount: 0,
      ...pricingVariables("aso-ebi", "trial", 3),
      deadline: null,
      eventDate: "2026-11-22",
      visibility: "private",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  const circleId = created.data.circle_insert.id;
  await dataConnect.executeMutation("ConfigureAsoEbiCircle", {
    circleId,
    actorId: creatorId,
    eventType: "thanksgiving",
    organizerName: "Aso-Ebi Organizer",
    paymentBankName: "Bond Test Bank",
    paymentAccountName: "Aso-Ebi Organizer",
    paymentAccountNumber: "0123456789",
    imageUrl: `/api/circles/${circleId}/aso-ebi-image?asset=event`,
    imageStoragePath: `circles/${circleId}/aso-ebi/event.png`,
    updatedAt: new Date().toISOString(),
  });

  const classicId = randomUUID().replaceAll("-", "");
  const premiumId = randomUUID().replaceAll("-", "");
  for (const [sortOrder, tier] of [
    {
      id: classicId,
      name: "Classic",
      price: 25000,
      fabricDescription: "Emerald brocade",
      appreciationGiftName: "Mug",
    },
    {
      id: premiumId,
      name: "Premium",
      price: 110000,
      fabricDescription: "Premium lace",
      appreciationGiftName: "Gas cooker",
    },
  ].entries()) {
    await dataConnect.executeMutation("CreateAsoEbiTier", {
      tierId: tier.id,
      circleId,
      name: tier.name,
      price: tier.price,
      fabricDescription: tier.fabricDescription,
      fabricImageUrl: null,
      fabricImageStoragePath: null,
      appreciationGiftName: tier.appreciationGiftName,
      appreciationGiftImageUrl: null,
      appreciationGiftImageStoragePath: null,
      availabilityNote: "Available while stock lasts",
      deliveryDetails: "Collection point announced by organizer",
      sortOrder,
      createdAt: new Date().toISOString(),
    });
  }

  await dataConnect.executeMutation("SelectAsoEbiTier", {
    circleId,
    memberId: creatorId,
    tierId: premiumId,
    expectedAmount: 110000,
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("UpdateAsoEbiFulfilment", {
    circleId,
    actorId: creatorId,
    memberId: creatorId,
    status: "paid",
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("UpdateAsoEbiFulfilment", {
    circleId,
    actorId: creatorId,
    memberId: creatorId,
    status: "preparing",
    updatedAt: new Date().toISOString(),
  });

  const detail = await dataConnect.executeQuery("GetAsoEbiCircleDetail", {
    circleId,
  });
  assert.equal(detail.data.circle.eventType, "thanksgiving");
  assert.equal(detail.data.circle.organizerName, "Aso-Ebi Organizer");
  assert.equal(detail.data.asoEbiTiers.length, 2);
  assert.equal(
    detail.data.circleMemberships[0].selectedAsoEbiTier.id,
    premiumId,
  );
  assert.equal(detail.data.circleMemberships[0].expectedAmount, 110000);
  assert.equal(detail.data.circleMemberships[0].fulfilmentStatus, "preparing");
});

test("Firebase persists Support Circle privacy, pledges, updates and support-delivered completion", async () => {
  const creatorId = `support-test-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Support Circle Organizer",
    email: `${creatorId}@example.test`,
  });
  const timestamp = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Community Care",
      type: "support",
      description: "A respectful community support persistence check.",
      targetAmount: 150000,
      ...pricingVariables("support", "trial", 3),
      deadline: "2026-12-15",
      eventDate: null,
      visibility: "private",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  const circleId = created.data.circle_insert.id;
  await dataConnect.executeMutation("ConfigureSupportCircle", {
    circleId,
    actorId: creatorId,
    supportType: "community_support",
    beneficiaryName: "Private Community Member",
    beneficiaryRelationship: "Community member",
    contributionMode: "equal",
    showBeneficiaryName: false,
    showTargetToMembers: true,
    showConfirmedTotalToMembers: true,
    hideIndividualAmounts: true,
    requireCreatorApproval: true,
    paymentBankName: "Bond Test Bank",
    paymentAccountName: "Support Circle Organizer",
    paymentAccountNumber: "0123456789",
    imageUrl: `/api/circles/${circleId}/support-image`,
    imageStoragePath: `circles/${circleId}/support/support.png`,
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("SetSupportMemberAllocation", {
    circleId,
    memberId: creatorId,
    expectedAmount: 50000,
    contributionStatus: "joined",
  });
  await dataConnect.executeMutation("RecordSupportPledge", {
    circleId,
    memberId: creatorId,
    amount: 50000,
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("CreateSupportUpdate", {
    circleId,
    authorId: creatorId,
    body: "The first coordination update is now available.",
    createdAt: new Date().toISOString(),
  });
  for (const [fromStatus, toStatus] of [
    ["draft", "published"],
    ["published", "active"],
    ["active", "target_reached"],
    ["target_reached", "fulfilment"],
    ["fulfilment", "completed"],
  ]) {
    await dataConnect.executeMutation("TransitionCircleWithAudit", {
      circleId,
      actorId: creatorId,
      fromStatus,
      toStatus,
      updatedAt: new Date().toISOString(),
      completedAt: toStatus === "completed" ? new Date().toISOString() : null,
      archiveAt: null,
      purgeAt: null,
    });
  }
  await dataConnect.executeMutation("SetSupportCompletionType", {
    circleId,
    actorId: creatorId,
    completionType: "support_delivered",
    updatedAt: new Date().toISOString(),
  });

  const detail = await dataConnect.executeQuery("GetSupportCircleDetail", {
    circleId,
  });
  assert.equal(detail.data.circle.supportType, "community_support");
  assert.equal(detail.data.circle.showBeneficiaryName, false);
  assert.equal(detail.data.circle.requireCreatorApproval, true);
  assert.equal(detail.data.circle.completionType, "support_delivered");
  assert.equal(detail.data.circle.status, "completed");
  assert.equal(detail.data.circleMemberships[0].pledgedAmount, 50000);
  assert.equal(detail.data.circleMemberships[0].contributionStatus, "pledged");
  assert.equal(detail.data.supportUpdates.length, 1);
});

test("Firebase completes, archives, and purges private circle data while retaining the audit record", async () => {
  const creatorId = `retention-test-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Retention Test Organizer",
    email: `${creatorId}@example.test`,
  });
  const createdAt = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Retention Verification Circle",
      type: "support",
      description: "Private content scheduled for deletion.",
      targetAmount: 100000,
      ...pricingVariables("support", "trial", 3),
      deadline: "2026-09-30",
      eventDate: null,
      visibility: "private",
      createdAt,
      updatedAt: createdAt,
    },
  );
  const circleId = created.data.circle_insert.id;
  await dataConnect.executeMutation("CreateSupportUpdate", {
    circleId,
    authorId: creatorId,
    body: "Temporary private communication.",
    createdAt: new Date().toISOString(),
  });

  const completedAt = new Date().toISOString();
  const retentionDueAt = new Date(
    new Date(completedAt).getTime() + 30 * 86_400_000,
  ).toISOString();
  for (const [fromStatus, toStatus] of [
    ["draft", "published"],
    ["published", "active"],
    ["active", "target_reached"],
    ["target_reached", "fulfilment"],
    ["fulfilment", "completed"],
  ]) {
    await dataConnect.executeMutation("TransitionCircleWithAudit", {
      circleId,
      actorId: creatorId,
      fromStatus,
      toStatus,
      updatedAt: completedAt,
      completedAt: toStatus === "completed" ? completedAt : null,
      retentionDueAt: toStatus === "completed" ? retentionDueAt : null,
      archiveAt: null,
      purgeAt: null,
    });
  }
  await dataConnect.executeMutation("SetCircleCompletionTypeWithAudit", {
    circleId,
    actorId: creatorId,
    completionType: "support_delivered",
    updatedAt: completedAt,
  });
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "completed",
    toStatus: "archived",
    updatedAt: completedAt,
    completedAt,
    retentionDueAt,
    archiveAt: completedAt,
    purgeAt: null,
  });

  const beforePurge = await dataConnect.executeQuery(
    "GetCircleRetentionPayload",
    { circleId },
  );
  assert.equal(beforePurge.data.circle.status, "archived");
  assert.equal(
    new Date(beforePurge.data.circle.retentionDueAt).getTime(),
    new Date(retentionDueAt).getTime(),
  );

  const purgeAt = new Date().toISOString();
  await dataConnect.executeMutation("PurgeCircleSensitiveData", {
    circleId,
    purgeAt,
  });

  const purged = await dataConnect.executeQuery("GetSupportCircleDetail", {
    circleId,
  });
  assert.equal(purged.data.circle.status, "purged");
  assert.equal(purged.data.circle.description, "");
  assert.equal(purged.data.circle.paymentAccountNumber, null);
  assert.equal(purged.data.circleMemberships.length, 0);
  assert.equal(purged.data.supportUpdates.length, 0);
  const audits = await dataConnect.executeQuery("GetCircleAuditEntries", {
    circleId,
  });
  assert.ok(audits.data.circleAuditEntries.length >= 8);
});

test("Firebase persists secure invitations, approvals, revocation and multi-circle membership", async () => {
  const creatorId = `invite-creator-${randomUUID()}`;
  const memberId = `invite-member-${randomUUID()}`;
  const pendingId = `invite-pending-${randomUUID()}`;
  for (const [id, displayName] of [
    [creatorId, "Invitation Creator"],
    [memberId, "Invited Member"],
    [pendingId, "Approval Member"],
  ]) {
    await dataConnect.upsert("user", {
      id,
      displayName,
      email: `${id}@example.test`,
    });
  }

  async function createCircle(name) {
    const createdAt = new Date().toISOString();
    // This positive journey represents an existing grandfathered circle, not
    // an unpaid model-priced draft or a simulated successful payment.
    const created = await dataConnect.executeMutation("CreateCircleDraft", {
      creatorId,
      name,
      type: "gift",
      description: "Invitation workflow persistence verification.",
      targetAmount: 90000,
      pricingPlan: "legacy",
      memberLimit: 10,
      activationPrice: 0,
      deadline: "2026-12-30",
      eventDate: null,
      visibility: "private",
      createdAt,
      updatedAt: createdAt,
    });
    const circleId = created.data.circle_insert.id;
    await dataConnect.executeMutation("ConfigureGiftCircle", {
      circleId,
      actorId: creatorId,
      giftTitle: "Synthetic invitation fixture",
      contributionMode: "custom",
      paymentBankName: "Fixture bank",
      paymentAccountName: "Fixture creator",
      paymentAccountNumber: "0123456789",
      imageUrl: "",
      imageStoragePath: "",
      updatedAt: createdAt,
    });
    await dataConnect.executeMutation("SetGiftMemberAllocation", {
      circleId,
      memberId: creatorId,
      expectedAmount: 30000,
      contributionStatus: "joined",
    });
    for (const [fromStatus, toStatus] of [
      ["draft", "published"],
      ["published", "active"],
    ]) {
      await dataConnect.executeMutation("TransitionCircleWithAudit", {
        circleId,
        actorId: creatorId,
        fromStatus,
        toStatus,
        updatedAt: new Date().toISOString(),
        completedAt: null,
        retentionDueAt: null,
        archiveAt: null,
        purgeAt: null,
      });
    }
    const persisted = await dataConnect.executeQuery("GetCircleEngineRecord", {
      circleId,
    });
    assert.equal(
      persisted.data.circle.pricingModelVersion,
      "legacy_universal_v1",
    );
    assert.equal(persisted.data.circle.activationStatus, "grandfathered");
    assert.equal(persisted.data.circle.status, "active");
    assert.equal(persisted.data.circle.contributionMode, "custom");
    return circleId;
  }

  async function createInvitation(
    circleId,
    tokenHash,
    requireApproval = false,
  ) {
    const createdAt = new Date().toISOString();
    const result = await dataConnect.executeMutation("CreateInvitation", {
      circleId,
      invitedById: creatorId,
      tokenHash,
      mode: "named",
      recipientName: "Invited member",
      recipientEmail: `${memberId}@example.test`,
      recipientPhone: null,
      expectedAmount: 30000,
      requireApproval,
      maxUses: 1,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      createdAt,
    });
    return result.data.invitation_insert.id;
  }

  const firstCircleId = await createCircle("Secure Invitation Circle");
  const firstHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
  const firstInvitationId = await createInvitation(firstCircleId, firstHash);
  await dataConnect.executeMutation("UpdateInvitationState", {
    invitationId: firstInvitationId,
    actorId: creatorId,
    circleId: firstCircleId,
    state: "sent",
    openedAt: null,
    revokedAt: null,
    updatedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("AcceptInvitationWithMembership", {
    invitationId: firstInvitationId,
    circleId: firstCircleId,
    userId: memberId,
    role: "member",
    expectedAmount: 30000,
    expectedMemberLimit: 10,
    nextMemberCount: 2,
    nextInvitationState: "accepted",
    nextUseCount: 1,
    respondedAt: new Date().toISOString(),
  });

  const approvalHash = randomUUID().replaceAll("-", "").padEnd(64, "1");
  const approvalInvitationId = await createInvitation(
    firstCircleId,
    approvalHash,
    true,
  );
  await dataConnect.executeMutation("RequestInvitationApproval", {
    invitationId: approvalInvitationId,
    circleId: firstCircleId,
    userId: pendingId,
    respondedAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("ApproveInvitationMembership", {
    invitationId: approvalInvitationId,
    circleId: firstCircleId,
    actorId: creatorId,
    userId: pendingId,
    role: "member",
    expectedAmount: 30000,
    expectedMemberLimit: 10,
    nextMemberCount: 3,
    nextInvitationState: "accepted",
    nextUseCount: 1,
    respondedAt: new Date().toISOString(),
  });

  const revokedHash = randomUUID().replaceAll("-", "").padEnd(64, "2");
  const revokedInvitationId = await createInvitation(
    firstCircleId,
    revokedHash,
  );
  await dataConnect.executeMutation("UpdateInvitationState", {
    invitationId: revokedInvitationId,
    actorId: creatorId,
    circleId: firstCircleId,
    state: "revoked",
    openedAt: null,
    revokedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const secondCircleId = await createCircle("Second Membership Circle");
  const secondHash = randomUUID().replaceAll("-", "").padEnd(64, "3");
  const secondInvitationId = await createInvitation(secondCircleId, secondHash);
  await dataConnect.executeMutation("AcceptInvitationWithMembership", {
    invitationId: secondInvitationId,
    circleId: secondCircleId,
    userId: memberId,
    role: "member",
    expectedAmount: 30000,
    expectedMemberLimit: 10,
    nextMemberCount: 2,
    nextInvitationState: "accepted",
    nextUseCount: 1,
    respondedAt: new Date().toISOString(),
  });

  const firstCircle = await dataConnect.executeQuery("GetCircleEngineRecord", {
    circleId: firstCircleId,
  });
  assert.deepEqual(
    new Set(firstCircle.data.circleMemberships.map((item) => item.user.id)),
    new Set([creatorId, memberId, pendingId]),
  );
  const secondCircle = await dataConnect.executeQuery("GetCircleEngineRecord", {
    circleId: secondCircleId,
  });
  assert.deepEqual(
    new Set(secondCircle.data.circleMemberships.map((item) => item.user.id)),
    new Set([creatorId, memberId]),
  );
  const revoked = await dataConnect.executeQuery("GetInvitationByTokenHash", {
    tokenHash: revokedHash,
  });
  assert.equal(revoked.data.invitations[0].state, "revoked");
  const approval = await dataConnect.executeQuery("GetInvitationAcceptances", {
    invitationId: approvalInvitationId,
  });
  assert.equal(approval.data.invitationAcceptances[0].status, "accepted");
});

test("Firebase receipt review accumulates partial payments, rejects, replaces, and audits", async () => {
  const creatorId = `receipt-creator-${randomUUID()}`;
  const memberId = `receipt-member-${randomUUID()}`;
  await Promise.all([
    dataConnect.upsert("user", {
      id: creatorId,
      displayName: "Receipt Creator",
      email: `${creatorId}@example.test`,
    }),
    dataConnect.upsert("user", {
      id: memberId,
      displayName: "Receipt Member",
      email: `${memberId}@example.test`,
    }),
  ]);
  const now = new Date().toISOString();
  const created = await dataConnect.executeMutation(
    "CreateModelPricedCircleDraft",
    {
      creatorId,
      name: "Receipt Review Circle",
      type: "gift",
      description: "Milestone 10 receipt verification.",
      targetAmount: 100000,
      ...pricingVariables("gift", "trial", 3),
      deadline: "2026-10-31",
      eventDate: null,
      visibility: "private",
      createdAt: now,
      updatedAt: now,
    },
  );
  const circleId = created.data.circle_insert.id;
  await dataConnect.executeMutation("AddCircleMemberWithAudit", {
    circleId,
    actorId: creatorId,
    memberId,
    role: "member",
    createdAt: new Date().toISOString(),
  });
  await dataConnect.executeMutation("TransitionCircleWithAudit", {
    circleId,
    actorId: creatorId,
    fromStatus: "draft",
    toStatus: "published",
    updatedAt: new Date().toISOString(),
    completedAt: null,
    archiveAt: null,
    purgeAt: null,
  });
  // Receipt submissions require a joined member, not an outstanding invitation.
  await dataConnect.upsert("circleMembership", {
    circleId,
    userId: memberId,
    role: "member",
    membershipStatus: "joined",
  });
  await dataConnect.executeMutation("SetGiftMemberAllocation", {
    circleId,
    memberId,
    expectedAmount: 100000,
    contributionStatus: "joined",
  });

  async function submit(amount, status = "awaiting_confirmation") {
    const receiptId = randomUUID();
    await dataConnect.executeMutation("SubmitReceiptWithAudit", {
      receiptId,
      circleId,
      uploaderId: memberId,
      amount,
      note: "Bank transfer",
      imageUrl: `/api/circles/${circleId}/receipts/${receiptId}/image`,
      imageStoragePath: `receipts/${circleId}/${memberId}/${receiptId}.jpg`,
      contentType: "image/jpeg",
      status,
      overpaymentAmount: status === "overpayment_review" ? 10000 : 0,
      submittedAt: new Date().toISOString(),
    });
    return receiptId;
  }

  async function review(
    receiptId,
    amount,
    fromAmount,
    decision,
    reason = null,
    previousCircleContributedAmount = fromAmount,
  ) {
    const nextAmount =
      decision === "approve" ? fromAmount + amount : fromAmount;
    await dataConnect.executeMutation("ReviewReceiptWithAudit", {
      receiptId,
      circleId,
      uploaderId: memberId,
      reviewerId: creatorId,
      receiptStatus: decision === "approve" ? "confirmed" : "rejected",
      rejectionReason: reason,
      reviewedAt: new Date().toISOString(),
      membershipStatus:
        decision === "reject"
          ? fromAmount > 0
            ? "part_paid"
            : "rejected"
          : nextAmount >= 100000
            ? "paid"
            : "part_paid",
      previousConfirmedAmount: fromAmount,
      previousCircleContributedAmount,
      nextConfirmedAmount: nextAmount,
      nextCircleContributedAmount: nextAmount,
      auditAction:
        decision === "approve" ? "receipt_confirmed" : "receipt_rejected",
      materialChanges: JSON.stringify({
        receiptId,
        amount,
        rejectionReason: reason,
      }),
    });
  }

  const first = await submit(40000);
  await review(first, 40000, 0, "approve");
  // A second reviewer reading current totals must still be unable to change the decision.
  await assert.rejects(
    review(first, 40000, 40000, "reject", "Already seen"),
    /Receipt already reviewed or unavailable/,
  );
  const second = await submit(30000);
  // Simulate the old snapshots of two concurrent review requests. Every failed
  // precondition rolls back the receipt, totals and audit together.
  await assert.rejects(
    review(second, 30000, 40000, "approve", null, 0),
    /Circle balance or status changed/,
  );
  await assert.rejects(
    review(second, 30000, 0, "approve", null, 40000),
    /Member balance or membership changed/,
  );
  await review(second, 30000, 40000, "approve");
  const rejected = await submit(40000, "overpayment_review");
  await review(rejected, 40000, 70000, "reject", "Amount exceeds balance.");

  const replacement = randomUUID();
  await dataConnect.executeMutation("ReplaceReceiptWithAudit", {
    receiptId: replacement,
    replacedReceiptId: rejected,
    circleId,
    uploaderId: memberId,
    amount: 30000,
    note: "Corrected transfer",
    imageUrl: `/api/circles/${circleId}/receipts/${replacement}/image`,
    imageStoragePath: `receipts/${circleId}/${memberId}/${replacement}.jpg`,
    contentType: "image/jpeg",
    status: "awaiting_confirmation",
    overpaymentAmount: 0,
    submittedAt: new Date().toISOString(),
  });
  await review(replacement, 30000, 70000, "approve");

  const workspace = await dataConnect.executeQuery("GetContributionWorkspace", {
    circleId,
  });
  const membership = workspace.data.circleMemberships.find(
    (item) => item.user.id === memberId,
  );
  assert.equal(membership.confirmedAmount, 100000);
  assert.equal(membership.contributionStatus, "paid");
  assert.equal(workspace.data.circle.contributedAmount, 100000);
  assert.deepEqual(
    workspace.data.receipts.map((receipt) => receipt.status).sort(),
    ["confirmed", "confirmed", "confirmed", "replaced"],
  );
  const audit = await dataConnect.executeQuery("GetCircleAuditEntries", {
    circleId,
  });
  assert.deepEqual(
    audit.data.circleAuditEntries
      .filter((entry) => entry.action.startsWith("receipt_"))
      .map((entry) => entry.action),
    [
      "receipt_uploaded",
      "receipt_confirmed",
      "receipt_uploaded",
      "receipt_confirmed",
      "receipt_uploaded",
      "receipt_rejected",
      "receipt_replaced",
      "receipt_confirmed",
    ],
  );
});

test("device registrations persist, reassign shared-device ownership and delete only owned tokens", async () => {
  assert.ok(
    /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(
      process.env.DATA_CONNECT_EMULATOR_HOST ?? "",
    ),
    "Device persistence acceptance must use the local Data Connect emulator.",
  );
  const firstUser = `device-first-${randomUUID()}`;
  const secondUser = `device-second-${randomUUID()}`;
  for (const id of [firstUser, secondUser]) {
    await dataConnect.upsert("user", {
      id,
      displayName: "Device acceptance user",
    });
  }
  const tokenId = randomUUID();
  const variables = {
    tokenId,
    userId: firstUser,
    token: "test-device-token",
    platform: "android",
    updatedAt: new Date().toISOString(),
  };
  const metadata = async (userId) =>
    (await dataConnect.executeQuery("GetUserDeviceRegistrations", { userId }))
      .data.deviceRegistrations;
  await dataConnect.executeMutation("RegisterDeviceRegistration", variables);
  await dataConnect.executeMutation("RegisterDeviceRegistration", variables);
  const firstRows = await metadata(firstUser);
  assert.equal(firstRows.length, 1);
  assert.equal(firstRows[0].platform, "android");
  assert.equal(
    firstRows[0].token,
    undefined,
    "Account metadata must not expose raw push credentials.",
  );
  await dataConnect.executeMutation("RegisterDeviceRegistration", {
    ...variables,
    userId: secondUser,
    platform: "ios",
  });
  assert.equal((await metadata(firstUser)).length, 0);
  assert.equal((await metadata(secondUser)).length, 1);
  await dataConnect.executeMutation("DeleteDeviceRegistration", {
    userId: firstUser,
    tokenId,
  });
  assert.equal(
    (await metadata(secondUser)).length,
    1,
    "Previous owner cannot remove the reassigned registration.",
  );
  await dataConnect.executeMutation("DeleteUserDeviceRegistrations", {
    userId: firstUser,
  });
  assert.equal((await metadata(secondUser)).length, 1);
  await dataConnect.executeMutation("DeleteDeviceRegistration", {
    userId: secondUser,
    tokenId,
  });
  assert.equal((await metadata(secondUser)).length, 0);
});

test("deadline SQL cursor uses real UUID ordering and survives earlier circle closure", async () => {
  const creatorId = `deadline-cursor-${randomUUID()}`;
  await dataConnect.upsert("user", {
    id: creatorId,
    displayName: "Deadline cursor test",
  });
  const rows = Array.from({ length: 3 }, () => ({
    id: randomUUID(),
    creatorId,
    name: "Synthetic deadline cursor",
    type: "gift",
    targetAmount: 1000,
    deadline: "2099-06-01",
    status: "active",
  })).sort((a, b) => a.id.localeCompare(b.id));
  for (const row of rows) await dataConnect.upsert("circle", row);
  const page = async (after) =>
    (
      await dataConnect.executeQuery("GetDeadlineNotificationCandidates", {
        from: "2099-06-01",
        to: "2099-06-01",
        after,
      })
    ).data.circles;
  assert.deepEqual(
    (await page(null)).map((row) => row.id),
    rows.map((row) => row.id),
  );
  assert.equal((await page(null))[0].deadline, "2099-06-01");
  await dataConnect.upsert("circle", { ...rows[0], status: "completed" });
  assert.deepEqual(
    (await page(rows[0].id)).map((row) => row.id),
    rows.slice(1).map((row) => row.id),
  );
  assert.deepEqual(await page(rows[2].id), []);
});
