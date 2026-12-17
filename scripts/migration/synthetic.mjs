// All identities, addresses, references and balances are disposable fixtures.
import { readFile } from "node:fs/promises";
import { fields, readCopy } from "./firebase.mjs";
const date = "2026-12-17T02:30:00.000Z";
const person = (n) => ({ id: "user" + n });
export const cid = (n) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const circle = (n) => ({ id: cid(n) });
export async function sampleCopy() {
  const t = Object.fromEntries(Object.keys(fields).map((k) => [k, []]));
  const jpg = await readFile(
    new URL("../../public/images/onboarding/group-gifts.jpg", import.meta.url),
  );
  let start = 2;
  while (jpg[start] === 255 && jpg[start + 1] >= 224 && jpg[start + 1] <= 239)
    start += 2 + jpg.readUInt16BE(start + 2);
  const files = new Map();
  function photo(name) {
    const bytes = Buffer.concat([
      jpg.subarray(0, 2),
      Buffer.alloc(files.size, 255),
      jpg.subarray(start),
    ]);
    files.set(name, bytes);
    return name;
  }
  for (const [index, name] of ["Tola", "Ada", "Sam"].entries()) {
    const n = index + 1;
    t.users.push({
      ...person(n),
      displayName: name,
      email: "user" + n + "@example.test",
      profileImage: photo("profile/" + n + ".jpg"),
      createdAt: date,
      termsAcceptedAt: date,
      privacyAcceptedAt: date,
      marketingCommunication: n === 1,
      accountStatus: "active",
      emailNotifications: true,
    });
  }
  for (const [index, type] of ["gift", "support", "aso-ebi"].entries()) {
    const n = index + 1;
    t.circles.push({
      ...circle(n),
      creator: person(1),
      name: "Sample " + type,
      type,
      targetAmount: n === 3 ? 15000 : 200000,
      contributedAmount: n === 1 ? 70000 : 0,
      memberCount: 2,
      memberLimit: 10,
      status: "active",
      createdAt: date,
      updatedAt: date,
      deadline: "2030-05-08",
      paymentBankName: "Test bank",
      paymentAccountName: "Sample collector",
      paymentAccountNumber: "0000000000",
      imageStoragePath: photo("circles/" + n + ".jpg"),
      showBeneficiaryName: false,
      showConfirmedTotalToMembers: n !== 2,
    });
    for (const u of [1, 2])
      t.circleMemberships.push({
        circle: circle(n),
        user: person(u),
        role: u === 1 ? "creator" : "member",
        membershipStatus: "joined",
        expectedAmount: n === 3 ? (u === 2 ? 15000 : 0) : 100000,
        confirmedAmount: n === 1 && u === 2 ? 70000 : 0,
        pledgedAmount: n === 2 && u === 2 ? 30000 : 0,
        joinedAt: date,
        selectedAsoEbiTier: n === 3 && u === 2 ? { id: cid(20) } : null,
        fulfilmentStatus: n === 3 && u === 2 ? "preparing" : "joined",
      });
  }
  for (const [i, status] of [
    "confirmed",
    "rejected",
    "awaiting_confirmation",
  ].entries()) {
    t.receipts.push({
      id: cid(10 + i),
      circle: circle(1),
      uploadedBy: person(2),
      amount: [70000, 5000, 20000][i],
      status,
      submittedAt: date,
      reviewedBy: i !== 2 ? person(1) : null,
      reviewedAt: i !== 2 ? date : null,
      rejectionReason: i === 1 ? "Incorrect date" : null,
      replacementOfId: i === 2 ? cid(11) : null,
      contentType: "image/jpeg",
      imageStoragePath: photo("receipts/" + i + ".jpg"),
    });
  }
  t.asoEbiTiers.push({
    id: cid(20),
    circle: circle(3),
    name: "Friends",
    price: 15000,
    fabricDescription: "Blue fabric",
    fabricImageStoragePath: photo("ceremony/fabric.jpg"),
    appreciationGiftImageStoragePath: photo("ceremony/gift.jpg"),
    appreciationGiftName: "Scarf",
  });
  t.circleActivations.push({
    id: cid(30),
    circle: circle(1),
    creator: person(1),
    provider: "paystack",
    providerReference: "synthetic-legacy",
    status: "paid",
    pricePaidMinor: 150000,
    currency: "NGN",
    createdAt: date,
    paidAt: date,
  });
  t.invitations.push({
    id: cid(31),
    circle: circle(2),
    invitedBy: person(1),
    tokenHash: "retired-demo",
    recipientEmail: "user2@example.test",
    expectedAmount: 100000,
    acceptedBy: person(2),
    createdAt: date,
    expiresAt: "2028-01-02T00:00:00Z",
  });
  t.invitationAcceptances.push({
    invitation: { id: cid(31) },
    user: person(2),
    status: "accepted",
    createdAt: date,
  });
  t.announcements.push({
    id: cid(32),
    circle: circle(1),
    author: person(1),
    title: "Gift",
    body: "This is an old announcement.",
    createdAt: date,
  });
  t.notifications.push({
    id: cid(33),
    recipient: person(2),
    circle: circle(1),
    type: "announcement",
    body: "Seen",
    dedupeKey: "historical",
    createdAt: date,
    readAt: date,
  });
  t.accountPrivacyRequests.push({
    id: "sample-request",
    user: person(2),
    kind: "export",
    status: "requested",
    createdAt: date,
    updatedAt: date,
  });
  // Exercise actual pagination and field selection paths, never a production secret.
  const auth = {
    async listUsers(_, token) {
      const i = Number(token ?? 0);
      return {
        users: [
          {
            uid: t.users[i].id,
            email: t.users[i].email,
            emailVerified: true,
            disabled: i === 2,
            passwordHash: "not-exported",
          },
        ],
        pageToken: i + 1 < t.users.length ? String(i + 1) : undefined,
      };
    },
  };
  const sql = {
    async executeGraphqlRead(q, { variables: { limit, offset } }) {
      const name = q.match(/\{ (\w+)\(limit:/)[1];
      return { data: { [name]: t[name].slice(offset, offset + limit) } };
    },
  };
  const bucket = {
    name: "synthetic-copy.appspot.com",
    exists: async () => [true],
    async getFiles(q) {
      const n = Number(q.pageToken ?? 0);
      return [
        [...files].slice(n, n + 3).map(([name, b]) => ({
          name,
          metadata: { size: String(b.length), generation: "1" },
        })),
        n + 3 < files.size ? { ...q, pageToken: String(n + 3) } : null,
      ];
    },
    file: (name) => ({ download: async () => [files.get(name)] }),
  };
  return readCopy({ auth, sql, bucket, limit: 2 });
}
