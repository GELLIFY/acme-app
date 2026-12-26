import {
  DeleteObjectCommand,
  paginateListObjectsV2,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { readText, s3 } from "./shared";

// The previews, kept as small files next to theirs:
//   registry/slots/<slot>.json   a finished environment
//   registry/claims/<slot>       who has it: a PR number, or "pool" while the pool works on it
//
// "slot" is an environment made before any PR needs it. Each PR takes one and keeps it.

export type Slot = { name: string; site: string; databaseHost: string };

const slotKey = (slot: string) => `registry/slots/${slot}.json`;
const claimKey = (slot: string) => `registry/claims/${slot}`;

async function listNames(Bucket: string, Prefix: string) {
  const names: string[] = [];
  for await (const page of paginateListObjectsV2(
    { client: s3 },
    { Bucket, Prefix },
  )) {
    for (const { Key } of page.Contents ?? []) {
      if (Key) names.push(Key.slice(Prefix.length).replace(/\.json$/, ""));
    }
  }
  return names;
}

export async function readSlots(bucket: string) {
  const names = await listNames(bucket, "registry/slots/");
  const slots = await Promise.all(
    names.map(async (name) => {
      const text = await readText(bucket, slotKey(name));
      return text ? (JSON.parse(text) as Slot) : undefined;
    }),
  );
  return slots.filter((slot) => slot !== undefined);
}

/** Who has each slot. */
export async function readClaims(bucket: string) {
  const names = await listNames(bucket, "registry/claims/");
  const claims = new Map<string, string>();
  await Promise.all(
    names.map(async (name) => {
      const owner = await readText(bucket, claimKey(name));
      if (owner) claims.set(name, owner);
    }),
  );
  return claims;
}

/** Takes a slot, or returns false when somebody else was first. */
export async function claim(bucket: string, slot: string, owner: string) {
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: claimKey(slot),
        Body: owner,
        // S3 accepts only the first of several, so two PRs can't get the same slot
        IfNoneMatch: "*",
      }),
    );
    return true;
  } catch (error) {
    const lost =
      error instanceof Error &&
      ["PreconditionFailed", "ConditionalRequestConflict"].includes(error.name);
    if (lost) return false;
    throw error;
  }
}

export const saveSlot = (Bucket: string, slot: Slot) =>
  s3.send(
    new PutObjectCommand({
      Bucket,
      Key: slotKey(slot.name),
      Body: JSON.stringify(slot),
      ContentType: "application/json",
    }),
  );

export const forgetSlot = (Bucket: string, slot: string) =>
  s3.send(new DeleteObjectCommand({ Bucket, Key: slotKey(slot) }));

export const releaseClaim = (Bucket: string, slot: string) =>
  s3.send(new DeleteObjectCommand({ Bucket, Key: claimKey(slot) }));
