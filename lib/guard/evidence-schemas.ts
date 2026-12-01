import { z } from "zod";
import { isoDateTime } from "../zod/iso-datetime.ts";

/**
 * The two schemas every consumer of evidence shares: one observed fact with its
 * provenance, and the output of a deterministic policy evaluation over a set of
 * them. They carry no network, no venue and no settlement — only what was read,
 * from whom, when, and what the policy made of it.
 */

const HEX_HASH = /^0x[0-9a-fA-F]{64}$/;
const CAIP2 = /^[a-z0-9-]+:[A-Za-z0-9-]+$/;

const timestamp = isoDateTime({ offset: true });

const evidenceFactScalar = z.union([
  z.string().max(4_096),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const evidenceFactObject = z.record(z.string().min(1).max(128), evidenceFactScalar);
const evidenceFactValue = z.union([evidenceFactScalar, evidenceFactObject, z.array(z.union([evidenceFactScalar, evidenceFactObject])).max(128)]);

export const EvidenceItemSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    id: z.string().min(3).max(128),
    provider: z.string().min(1).max(128),
    sourceRef: z.string().min(1).max(512),
    adapter: z.string().min(1).max(128),
    adapterVersion: z.string().min(1).max(128),
    sourceType: z.string().min(1).max(128),
    observedAt: timestamp,
    receivedAt: timestamp,
    validUntil: timestamp,
    confidence: z.string().min(1).max(128),
    coverage: z
      .object({
        subjectRefs: z.array(z.string().min(1).max(256)).min(1).max(64),
        fields: z.array(z.string().min(1).max(128)).min(1).max(128),
        limitations: z.array(z.string().min(1).max(256)).max(64),
      })
      .strict(),
    availability: z.enum(["AVAILABLE", "PARTIAL", "UNAVAILABLE", "UNSUPPORTED"]),
    verificationStatus: z.enum([
      "PROVIDER_REPORTED",
      "DETERMINISTICALLY_DERIVED",
      "ONCHAIN_VERIFIED",
      "NOT_VERIFIED",
      "CONFLICTING",
    ]),
    chainRef: z.string().regex(CAIP2).nullable(),
    blockRef: z.string().min(1).max(256).nullable(),
    transactionRef: z.string().min(1).max(256).nullable(),
    status: z.enum(["VALID", "STALE", "MISSING", "CONFLICTING", "UNAVAILABLE", "UNSUPPORTED"]),
    requestHash: z.string().regex(HEX_HASH),
    responseHash: z.string().regex(HEX_HASH),
    responseDigest: z.string().regex(HEX_HASH),
    reason: z.string().min(1).max(512).nullable(),
    transformationVersion: z.string().min(1).max(128),
    fallbackUsed: z.boolean(),
    facts: z.record(z.string().min(1).max(128), evidenceFactValue),
  })
  .strict()
  .superRefine((value, context) => {
    if (Date.parse(value.receivedAt) < Date.parse(value.observedAt)) {
      context.addIssue({
        code: "custom",
        path: ["receivedAt"],
        message: "Evidence cannot be received before it is observed.",
      });
    }
    if (Date.parse(value.validUntil) < Date.parse(value.observedAt)) {
      context.addIssue({
        code: "custom",
        path: ["validUntil"],
        message: "Evidence validity cannot precede observation.",
      });
    }
    if (value.responseDigest !== value.responseHash) {
      context.addIssue({
        code: "custom",
        path: ["responseDigest"],
        message: "Evidence response digest must match the compatibility response hash.",
      });
    }
    if (value.availability !== "AVAILABLE" && !value.reason) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Non-available evidence requires an explicit reason.",
      });
    }
    const expectedAvailability = {
      VALID: "AVAILABLE",
      STALE: "PARTIAL",
      MISSING: "PARTIAL",
      CONFLICTING: "PARTIAL",
      UNAVAILABLE: "UNAVAILABLE",
      UNSUPPORTED: "UNSUPPORTED",
    }[value.status];
    if (value.availability !== expectedAvailability) {
      context.addIssue({
        code: "custom",
        path: ["availability"],
        message: "Evidence availability must agree with its status.",
      });
    }
    if (value.fallbackUsed && !value.reason) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Fallback evidence must disclose why the fallback was used.",
      });
    }
  });

/**
 * Immutable, versioned output of deterministic policy evaluation.
 *
 * This is deliberately separate from evidence, authorization, execution and
 * reconciliation. A consumer can therefore persist or validate the policy
 * decision without treating it as permission to sign or proof of settlement.
 */
export const PolicyResultSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    id: z.string().min(3).max(128),
    intentId: z.string().min(3).max(128),
    intentRevision: z.number().int().positive(),
    policyRef: z
      .object({
        id: z.string().min(1).max(128),
        version: z.number().int().positive(),
      })
      .strict(),
    policyVersion: z.number().int().positive(),
    policyDigest: z.string().regex(HEX_HASH),
    evidenceRoot: z.string().regex(HEX_HASH),
    evidenceRefs: z.array(z.string().min(3).max(128)).max(256),
    decision: z.enum([
      "ALLOWED_BY_POLICY",
      "REVIEW_REQUIRED",
      "BLOCKED_BY_RULE",
      "INSUFFICIENT_EVIDENCE",
      "UNSUPPORTED",
      "EXPIRED",
    ]),
    status: z.enum(["PASS", "WARN", "BLOCK", "NOT_EVALUATED"]),
    blockers: z.array(z.string().min(1).max(256)).max(128),
    warnings: z.array(z.string().min(1).max(256)).max(128),
    evaluatedAt: timestamp,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.policyRef.version !== value.policyVersion) {
      context.addIssue({
        code: "custom",
        path: ["policyVersion"],
        message: "Policy result version must match its bound policy reference.",
      });
    }
  });
