// Read only. No implicit project, default bucket, production target or network
// connection is needed to run the synthetic rehearsal.
import { sha256 } from "../../worker/src/jobs/backup.ts";

export const fields = {
  users:
    "id displayName phone email profileImage termsAcceptedAt privacyAcceptedAt emailNotifications browserPushNotifications commentNotifications contributionReminders circleUpdateNotifications marketingCommunication accountStatus createdAt",
  circles:
    "id creator { id } name type description imageStoragePath imageUrl giftTitle contributionMode supportType beneficiaryName showBeneficiaryName showTargetToMembers showConfirmedTotalToMembers hideIndividualAmounts requireCreatorApproval commentsEnabled paymentBankName paymentAccountName paymentAccountNumber targetAmount contributedAmount memberCount memberLimit deadline status createdAt updatedAt activatedAt completedAt purgeAt",
  circleMemberships:
    "circle { id } user { id } role membershipStatus expectedAmount pledgedAmount confirmedAmount receiptStoragePath selectedAsoEbiTier { id } fulfilmentStatus notificationsMuted joinedAt",
  receipts:
    "id circle { id } uploadedBy { id } amount note imageStoragePath contentType status replacementOfId rejectionReason reviewedBy { id } submittedAt reviewedAt",
  invitations:
    "id circle { id } invitedBy { id } tokenHash mode recipientName recipientEmail recipientPhone expectedAmount requireApproval state maxUses useCount expiresAt acceptedBy { id } createdAt",
  invitationAcceptances:
    "invitation { id } user { id } status createdAt respondedAt",
  asoEbiTiers:
    "id circle { id } name price fabricDescription fabricImageStoragePath fabricImageUrl appreciationGiftName appreciationGiftImageStoragePath appreciationGiftImageUrl deliveryDetails",
  circleActivations:
    "id circle { id } creator { id } provider providerReference status pricePaidMinor currency createdAt paidAt",
  accountPrivacyRequests: "id user { id } kind status createdAt updatedAt",
  announcements:
    "id circle { id } author { id } title body pinned important commentsEnabled createdAt deletedAt",
  comments:
    "id circle { id } author { id } announcementId parentCommentId body status deletionReason createdAt deletedAt",
  commentReports:
    "id circle { id } comment { id } reporter { id } reason status createdAt",
  notifications:
    "id recipient { id } circle { id } type body dedupeKey readAt dismissedAt createdAt",
  supportUpdates: "id circle { id } author { id } body createdAt",
};
const pageKey = {
  circleMemberships: "[{circleId:ASC},{userId:ASC}]",
  invitationAcceptances: "[{invitationId:ASC},{userId:ASC}]",
};
export async function readCopy({ auth, sql, bucket, limit = 100 }) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw Error("Invalid SQL Connect page size");
  const source = {
    auth: [],
    tables: {},
    files: [],
    bucket: bucket?.name ?? null,
    storage: "absent",
  };
  const tokens = new Set();
  let token;
  do {
    const page = await auth.listUsers(1000, token);
    for (const {
      uid,
      email,
      emailVerified,
      disabled,
      displayName,
      metadata,
    } of page.users) {
      // Do not copy password hashes, salts, tokens, admin claims or sessions.
      source.auth.push({
        uid,
        email,
        emailVerified,
        disabled,
        displayName,
        createdAt: metadata?.creationTime,
      });
    }
    token = page.pageToken;
    if (token && tokens.has(token)) throw Error("Auth pagination stalled");
    tokens.add(token);
  } while (token);
  for (const [table, selection] of Object.entries(fields)) {
    const rows = (source.tables[table] = []);
    const seen = new Set();
    const query =
      "query RecoveryPage($limit:Int!,$offset:Int!){ " +
      table +
      "(limit:$limit,offset:$offset,orderBy:" +
      (pageKey[table] ?? "{id:ASC}") +
      ") { " +
      selection +
      " } }";
    for (let offset = 0; ; offset += limit) {
      const page = await sql.executeGraphqlRead(query, {
        variables: { limit, offset },
      });
      const records = page.data?.[table];
      if (
        page.errors?.length ||
        !Array.isArray(records) ||
        records.length > limit
      )
        throw Error("SQL Connect read failed: " + table);
      // An ignored offset or overlapping page must not produce an unbounded
      // read or a duplicate import. Compound keys are the same as in the schema.
      for (const row of records) {
        const keys =
          table === "circleMemberships"
            ? [row.circle?.id, row.user?.id]
            : table === "invitationAcceptances"
              ? [row.invitation?.id, row.user?.id]
              : [row.id];
        const key = JSON.stringify(keys);
        if (keys.some((k) => typeof k !== "string" || !k) || seen.has(key))
          throw Error("SQL Connect pagination failed: " + table);
        seen.add(key);
      }
      rows.push(...records);
      if (records.length < limit) break;
    }
  }
  if (bucket) {
    try {
      const [exists] = await bucket.exists();
      if (!exists) return source;
    } catch (error) {
      if (error.code === 404) return source;
      throw error;
    }
    source.storage = "available";
    let query = { autoPaginate: false, maxResults: 100 };
    const cursors = new Set();
    do {
      const [files, next] = await bucket.getFiles(query);
      for (const file of files) {
        const { name } = file;
        const generation = file.metadata.generation;
        const size = Number(file.metadata.size);
        if (
          !generation ||
          !Number.isSafeInteger(size) ||
          size < 1 ||
          size > 8388608
        )
          throw Error("Unsupported object size or generation");
        const [data] = await bucket
          .file(name, { generation })
          .download({ validation: "crc32c" });
        if (size !== data.length)
          throw Error("Object length changed during copy");
        source.files.push({
          name,
          generation,
          size,
          sha256: await sha256(data),
          data,
        });
      }
      query = next;
      if (query && (!query.pageToken || cursors.has(query.pageToken)))
        throw Error("Storage pagination stalled");
      if (query) cursors.add(query.pageToken);
    } while (query);
  }
  return source;
}
// Operator-only branch. Requires a dedicated read-only frozen project COPY.
// Google's ambient default project is deliberately never used.
export async function readIsolatedProject(env = process.env) {
  const {
    MIGRATION_COPY_PROJECT_ID: projectId,
    MIGRATION_COPY_LOCATION: location,
    MIGRATION_COPY_SERVICE: serviceId,
    MIGRATION_COPY_CONNECTOR: connectorName,
    MIGRATION_COPY_BUCKET: bucketName,
  } = env;
  if (
    !/^[a-z][a-z0-9-]{3,23}-copy$/.test(projectId ?? "") ||
    !location ||
    !serviceId ||
    !connectorName ||
    !env.GOOGLE_APPLICATION_CREDENTIALS ||
    projectId === env.FIREBASE_PROJECT_ID ||
    projectId === env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    ![
      projectId + ".appspot.com",
      projectId + ".firebasestorage.app",
      "absent",
    ].includes(bucketName) ||
    env.MIGRATION_COPY_CONFIRMED !== projectId
  )
    throw Error("Only an explicitly confirmed frozen project copy is allowed");
  const { initializeApp, applicationDefault, deleteApp } = await import(
    "firebase-admin/app"
  );
  const { getAuth } = await import("firebase-admin/auth");
  const { getDataConnect } = await import("firebase-admin/data-connect");
  const { getStorage } = await import("firebase-admin/storage");
  const app = initializeApp(
    { credential: applicationDefault(), projectId },
    "recovery-copy",
  );
  try {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error("Invalid SQL Connect page size");
    const source = {
      auth: getAuth(app),
      sql: getDataConnect({ serviceId, location, connectorName }, app),
      bucket:
        bucketName === "absent" ? null : getStorage(app).bucket(bucketName),
    };
    return await readCopy(source);
  } finally {
    await deleteApp(app);
  }
}
