import { durable, sha256 } from "../../worker/src/jobs/backup.ts";
import { validJpeg } from "../../worker/src/jpeg.ts";
import { install } from "./restore.mjs";

const id = (r) => {
  if (typeof r?.id !== "string" || !r.id.length || r.id.length > 180)
    throw Error("Missing opaque ID");
  return r.id;
};
const time = (s) => {
  const v = Date.parse(s);
  if (!Number.isSafeInteger(v)) throw Error("Missing or invalid timestamp");
  return v;
};
const maybe = (s) => (s == null ? null : time(s));
const amount = (v, min = 0) => {
  if (!Number.isSafeInteger(v) || v < min) throw Error("Invalid whole amount");
  return v;
};
const unique = (items, key) => {
  const index = new Map();
  for (const item of items) {
    const k = key(item);
    if (index.has(k)) throw Error("Duplicate source record");
    index.set(k, item);
  }
  return index;
};
const yes = (v, fallback = false) => Number(v ?? fallback);
const email = (e) => (typeof e === "string" ? e.trim().toLowerCase() : "");
const memberKey = (circle, user) => JSON.stringify([id(circle), id(user)]);
const byCircle = (c) => id(c.circle);
function objectPath(p, bucket) {
  if (!p) return null;
  if (p.startsWith("gs://" + bucket + "/")) return p.slice(bucket.length + 6);
  if (p.startsWith("https://")) {
    const u = new URL(p);
    const prefix = "/v0/b/" + bucket + "/o/";
    if (
      u.host === "firebasestorage.googleapis.com" &&
      u.pathname.startsWith(prefix)
    )
      return decodeURIComponent(u.pathname.slice(prefix.length));
    throw Error("Unverified external photo reference");
  }
  if (p.includes("://") || p.startsWith("/") || p.includes(".."))
    throw Error("Unsupported storage reference");
  return p;
}
export async function mapCopy(source) {
  const t = source.tables;
  const rows = Object.fromEntries(durable.map((n) => [n, []]));
  const profiles = unique(t.users, id);
  const auth = unique(source.auth, (u) => id({ id: u.uid }));
  const members = unique(t.circleMemberships, (m) =>
    memberKey(m.circle, m.user),
  );
  const circles = unique(t.circles, id);
  const tiers = unique(t.asoEbiTiers, id);
  const objects = unique(source.files, (o) => o.name);
  const exported = new Map(),
    images = new Map(),
    names = new Set();
  const sums = new Map(),
    memberSums = new Map();
  const sourceCounts = Object.fromEntries(
    Object.entries(t).map(([name, records]) => [name, records.length]),
  );
  let legacyConsent = 0;
  const addPhoto = async (reference, owner, purpose, circle, createdAt) => {
    if (!reference) return null;
    const path = objectPath(reference, source.bucket);
    const file = objects.get(path);
    if (!file)
      throw Error(
        source.storage === "absent"
          ? "Missing source bucket with file references"
          : "Missing source file",
      );
    if (exported.has(path)) throw Error("Ambiguous shared file ownership");
    if (
      file.size !== file.data.length ||
      file.size > 8388608 ||
      (await sha256(file.data)) !== file.sha256 ||
      !validJpeg(file.data)
    )
      throw Error(
        "Source is not a verified safe JPEG. Reconcile before import",
      );
    const upload = await sha256("firebase-object-v1:" + path);
    rows.uploads.push({
      id: upload,
      user_id: owner,
      circle_id: circle,
      purpose,
      status: "ready",
      bytes: file.size,
      sha256: file.sha256,
      created_at: createdAt,
      expires_at: 0,
      staged_cleaned: 1,
    });
    exported.set(path, upload);
    images.set(upload, file);
    return upload;
  };
  for (const uid of profiles.keys())
    if (!auth.has(uid)) throw Error("Profile without corresponding Auth user");
  for (const [uid, identity] of auth) {
    const u = profiles.get(uid) ?? {};
    const addr = email(identity.email);
    if (
      !addr ||
      !identity.emailVerified ||
      !addr.includes("@") ||
      (u.email && addr !== email(u.email)) ||
      names.has(addr)
    )
      throw Error("Unverified, duplicate or mismatched identity");
    names.add(addr);
    const created = time(u.createdAt ?? identity.createdAt);
    const terms = maybe(u.termsAcceptedAt),
      privacy = maybe(u.privacyAcceptedAt);
    // Historical acceptance is not consent to a new legal version or new marketing.
    if (terms !== null || privacy !== null || u.marketingCommunication) {
      for (const [purpose, at] of [
        ["terms", terms],
        ["privacy", privacy],
      ]) {
        if (at !== null)
          rows.consent_events.push({
            id: ++legacyConsent,
            user_id: uid,
            purpose,
            granted: 1,
            version: "firebase-legacy",
            created_at: at,
          });
      }
    }
    rows.users.push({
      id: uid,
      display_name: u.displayName ?? identity.displayName ?? "",
      email: addr,
      emailVerified: 1,
      phone: u.phone ?? null,
      photo_id: await addPhoto(u.profileImage, uid, "profile", null, created),
      status:
        identity.disabled || (u.accountStatus && u.accountStatus !== "active")
          ? "suspended"
          : "active",
      is_admin: 0,
      marketing: 0,
      legacy_marketing: yes(u.marketingCommunication),
      terms_at: null,
      privacy_at: null,
      createdAt: new Date(created).toISOString(),
      updatedAt: new Date(created).toISOString(),
      created_at: created,
    });
    rows.preferences.push({
      user_id: uid,
      email_notifications: yes(u.emailNotifications, true),
      browser_push_notifications: yes(u.browserPushNotifications),
      comment_notifications: yes(u.commentNotifications, true),
      contribution_reminders: yes(u.contributionReminders, true),
      circle_update_notifications: yes(u.circleUpdateNotifications, true),
    });
  }
  for (const [cid, c] of circles) {
    const owner = id(c.creator),
      created = time(c.createdAt),
      type = c.type.toUpperCase().replace("-", "_");
    const creator = members.get(memberKey(c, c.creator));
    if (
      !auth.has(owner) ||
      creator?.role !== "creator" ||
      creator.membershipStatus !== "joined"
    )
      throw Error("Invalid circle creator");
    const count = t.circleMemberships.filter(
      (m) => byCircle(m) === cid && m.membershipStatus === "joined",
    ).length;
    if (c.memberCount !== count) throw Error("Member count mismatch");
    const image = await addPhoto(
      c.imageStoragePath ?? c.imageUrl,
      owner,
      type === "GIFT" ? "gift" : "cover",
      cid,
      created,
    );
    rows.circles.push({
      id: cid,
      creator_id: owner,
      collector_id: owner,
      type,
      status: c.status.toUpperCase(),
      name: c.name,
      description: c.description ?? "",
      target: amount(c.targetAmount),
      member_limit: amount(c.memberLimit, 1),
      member_count: count,
      deadline: c.deadline ? time(c.deadline + "T23:59:59.999+01:00") : null,
      gift_title: c.giftTitle ?? null,
      gift_id: type === "GIFT" ? image : null,
      cover_id: type === "GIFT" ? null : image,
      bank_name: c.paymentBankName ?? null,
      account_name: c.paymentAccountName ?? null,
      account_number: c.paymentAccountNumber ?? null,
      split: type === "GIFT" ? (c.contributionMode ?? "equal") : "custom",
      support_type: c.supportType ?? null,
      beneficiary: c.beneficiaryName ?? null,
      private_beneficiary: 1 - yes(c.showBeneficiaryName, true),
      show_target: yes(c.showTargetToMembers, true),
      show_total: yes(c.showConfirmedTotalToMembers, true),
      hide_amounts: yes(c.hideIndividualAmounts, true),
      approval: yes(c.requireCreatorApproval),
      comments_enabled: yes(c.commentsEnabled, true),
      reminders_enabled: 0,
      published_at: maybe(c.activatedAt),
      created_at: created,
      updated_at: time(c.updatedAt),
      closed_at: maybe(c.completedAt),
      purge_at: maybe(c.purgeAt),
    });
  }
  for (const [tierId, tier] of tiers) {
    const c = circles.get(byCircle(tier));
    if (c?.type !== "aso-ebi") throw Error("Unmatched ceremony category");
    const owner = id(c.creator),
      created = time(c.createdAt);
    const gift = await addPhoto(
      tier.appreciationGiftImageStoragePath ?? tier.appreciationGiftImageUrl,
      owner,
      "gift",
      id(c),
      created,
    );
    const fabric = await addPhoto(
      tier.fabricImageStoragePath ?? tier.fabricImageUrl,
      owner,
      "fabric",
      id(c),
      created,
    );
    rows.categories.push({
      id: tierId,
      circle_id: id(c),
      name: tier.name,
      price: amount(tier.price, 1),
      gift: tier.appreciationGiftName ?? null,
      gift_upload_id: gift,
      legacy_description: tier.fabricDescription ?? null,
      legacy_delivery: tier.deliveryDetails ?? null,
    });
    if (fabric)
      rows.fabrics.push({
        id: tierId,
        circle_id: id(c),
        category_id: tierId,
        photo_id: fabric,
        name: tier.fabricDescription ?? null,
      });
  }
  for (const [key, m] of members) {
    const cid = byCircle(m),
      uid = id(m.user);
    if (
      !auth.has(uid) ||
      !circles.has(cid) ||
      !["joined", "left"].includes(m.membershipStatus)
    )
      throw Error("Orphaned or unsupported membership");
    const tierId = m.selectedAsoEbiTier?.id ?? null;
    if (tierId) {
      const tier = tiers.get(tierId);
      if (!tier || byCircle(tier) !== cid)
        throw Error("Category belongs to a different ceremony");
      // Legacy tier selections have no individual yards or delivery address.
      // Do not fabricate either. Keep the original status and fulfilment text.
      const status =
        {
          dispatched: "dispatched",
          delivered: "delivered",
          collected: "delivered",
          cancelled: "cancelled",
        }[m.fulfilmentStatus] ?? "placed";
      rows.orders.push({
        id: await sha256("legacy-order:" + key),
        circle_id: cid,
        user_id: uid,
        category_id: tierId,
        fabric_id:
          tier.fabricImageStoragePath || tier.fabricImageUrl ? tierId : null,
        yards: null,
        price: amount(m.expectedAmount, 1),
        status,
        created_at: time(m.joinedAt),
      });
    }
    rows.memberships.push({
      circle_id: cid,
      user_id: uid,
      role: m.role,
      share: amount(m.expectedAmount),
      status: m.membershipStatus,
      category_id: tierId,
      interested: Number(!!tierId),
      muted: yes(m.notificationsMuted),
      joined_at: time(m.joinedAt),
      legacy_pledge: amount(m.pledgedAmount ?? 0),
      legacy_fulfilment: m.fulfilmentStatus ?? null,
    });
  }
  const receipts = unique(t.receipts, id);
  for (const [rid, r] of receipts) {
    const cid = byCircle(r),
      uid = id(r.uploadedBy),
      submitted = time(r.submittedAt);
    const mk = memberKey(r.circle, r.uploadedBy);
    if (
      !members.has(mk) ||
      !r.imageStoragePath ||
      r.contentType !== "image/jpeg"
    )
      throw Error("Orphan or unsupported receipt");
    const previous = r.replacementOfId ? receipts.get(r.replacementOfId) : null;
    if (
      r.replacementOfId &&
      (!previous ||
        byCircle(previous) !== cid ||
        id(previous.uploadedBy) !== uid ||
        id(previous) === rid)
    )
      throw Error("Invalid receipt history");
    const status = r.status === "awaiting_confirmation" ? "pending" : r.status;
    const paid = amount(r.amount, 1);
    if (status === "confirmed") {
      sums.set(cid, amount((sums.get(cid) ?? 0) + paid));
      memberSums.set(mk, amount((memberSums.get(mk) ?? 0) + paid));
    }
    rows.receipts.push({
      id: rid,
      circle_id: cid,
      user_id: uid,
      upload_id: await addPhoto(
        r.imageStoragePath,
        uid,
        "receipt",
        cid,
        submitted,
      ),
      amount: paid,
      status,
      reason: r.rejectionReason ?? null,
      reviewer_id: r.reviewedBy?.id ?? null,
      reviewed_at: maybe(r.reviewedAt),
      created_at: submitted,
      replacement_of: r.replacementOfId ?? null,
      legacy_note: r.note ?? null,
    });
  }
  for (const [key, m] of members) {
    if (m.confirmedAmount !== (memberSums.get(key) ?? 0))
      throw Error("Member confirmed amount mismatch");
    if (
      m.receiptStoragePath &&
      !t.receipts.some(
        (r) =>
          memberKey(r.circle, r.uploadedBy) === key &&
          r.imageStoragePath === m.receiptStoragePath,
      )
    )
      throw Error("Unmatched member receipt");
  }
  if (objects.size !== exported.size)
    throw Error("Unreferenced source objects require review");
  for (const c of circles.values())
    if (c.contributedAmount !== (sums.get(c.id) ?? 0))
      throw Error("Circle confirmed amount mismatch");
  for (const i of t.invitations) {
    // Old reusable invitation secrets must not grant new access. Reissue after review.
    rows.invitations.push({
      id: id(i),
      circle_id: byCircle(i),
      digest: await sha256("retired:" + id(i) + ":" + i.tokenHash),
      email: i.recipientEmail ?? null,
      phone: i.recipientPhone ?? null,
      legacy_contact_name: i.recipientName ?? null,
      invited_by: id(i.invitedBy),
      share: amount(i.expectedAmount),
      status: i.acceptedBy ? "used" : "revoked",
      claimed_by: i.acceptedBy?.id ?? null,
      expires_at: time(i.expiresAt),
      created_at: time(i.createdAt),
    });
  }
  for (const a of t.invitationAcceptances)
    rows.historical_acceptances.push({
      invitation_id: id(a.invitation),
      user_id: id(a.user),
      status: a.status,
      created_at: time(a.createdAt),
      responded_at: maybe(a.respondedAt),
    });
  for (const a of t.circleActivations) {
    if (circles.get(byCircle(a))?.creator?.id !== id(a.creator))
      throw Error("Activation ownership mismatch");
    rows.historical_activations.push({
      id: id(a),
      circle_id: byCircle(a),
      creator_id: id(a.creator),
      provider: a.provider ?? null,
      provider_reference: a.providerReference ?? null,
      status: a.status,
      amount_minor: amount(a.pricePaidMinor),
      currency: a.currency,
      created_at: time(a.createdAt),
      settled_at: maybe(a.paidAt),
    });
  }
  for (const p of t.accountPrivacyRequests)
    rows.privacy_requests.push({
      id: id(p),
      user_id: id(p.user),
      email: email(auth.get(id(p.user))?.email),
      purpose: p.kind,
      status: p.status === "requested" ? "open" : p.status,
      created_at: time(p.createdAt),
      updated_at: time(p.updatedAt),
    });
  for (const a of [
    ...t.announcements.filter((r) => !r.deletedAt),
    ...t.supportUpdates,
  ]) {
    rows.announcements.push({
      id: id(a),
      circle_id: byCircle(a),
      source_author_id: id(a.author),
      title: a.title ?? "Support update",
      body: a.body,
      pinned: yes(a.pinned),
      important: yes(a.important),
      comments_enabled: yes(a.commentsEnabled),
      created_at: time(a.createdAt),
    });
  }
  const saved = new Set(rows.announcements.map((a) => a.id));
  for (const c of t.comments) {
    // Keep thread links and moderation status, never rehydrate deleted text.
    rows.comments.push({
      id: id(c),
      circle_id: byCircle(c),
      announcement_id: saved.has(c.announcementId) ? c.announcementId : null,
      user_id: id(c.author),
      body: c.deletedAt ? "" : c.body,
      hidden: Number(
        c.status !== "visible" ||
          !!c.deletedAt ||
          (!!c.announcementId && !saved.has(c.announcementId)),
      ),
      parent_id: c.parentCommentId ?? null,
      moderation_reason: c.deletionReason ?? null,
      created_at: time(c.createdAt),
    });
  }
  for (const r of t.commentReports)
    rows.message_reports.push({
      id: id(r),
      circle_id: byCircle(r),
      reporter: id(r.reporter),
      source: "comment",
      message_id: id(r.comment),
      reason: r.reason,
      status: r.status,
      created_at: time(r.createdAt),
    });
  for (const n of t.notifications)
    rows.notifications.push({
      id: id(n),
      user_id: id(n.recipient),
      circle_id: n.circle?.id ?? null,
      kind: n.type,
      body: n.body,
      event_key: n.dedupeKey,
      created_at: time(n.createdAt),
      read_at: maybe(n.readAt),
      dismissed_at: maybe(n.dismissedAt),
    });
  const expected = t.circles
    .map((c) => ({ id: c.id, confirmed: c.contributedAmount }))
    .sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  return {
    rows,
    sourceCounts,
    expected,
    source: (row) => images.get(row.id).data,
  };
}
export async function importCopy(copy, target) {
  const mapped = await mapCopy(copy);
  const report = await install({ ...mapped, target });
  return {
    ...report,
    source: {
      auth: copy.auth.length,
      storage: copy.storage,
      files: copy.files.length,
      ...mapped.sourceCounts,
    },
  };
}
