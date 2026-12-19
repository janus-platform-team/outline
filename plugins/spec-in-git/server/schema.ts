import { z } from "zod";
import { impactSchema } from "../shared/impact";
import {
  actions,
  isProposalBranch,
  issueKey,
  linearKey,
} from "../shared/types";
import { parseSpecification } from "./specification";

export const branch = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (value) =>
      !/[\s~^:?*[\]\\%#]|@{|\.{2}|^[-/]|[./]$|^@$/.test(value) &&
      value
        .split("/")
        .every(
          (part) => part && !part.startsWith(".") && !part.endsWith(".lock")
        ),
    "Invalid branch name"
  );
export const specPath = z
  .string()
  .max(512)
  .refine(
    (value) =>
      value.startsWith("specs/") &&
      value.endsWith(".md") &&
      !/[\\%?#\p{Cc}]/u.test(value) &&
      value.split("/").every((part) => part && !part.startsWith(".")),
    "Select a Markdown file under specs/"
  );
const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const releaseSchema = z.strictObject({
  tag: z.string().regex(/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/),
  sha,
});
const positive = z.number().int().positive();
const proposal = branch.refine((name) => name !== "main", "Main is read-only");

export const operation = z
  .object({
    action: z.enum(actions),
    release: releaseSchema.optional(),
    impact: impactSchema.optional(),
    ticket: z
      .string()
      .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
      .transform(linearKey)
      .pipe(z.string().regex(issueKey))
      .optional(),
    status: z.enum(["development", "implemented", "abandoned"]).optional(),
    branch: branch.optional(),
    base: branch.optional(),
    path: specPath.optional(),
    sha: sha.optional(),
    create: z.boolean().optional(),
    title: z
      .string()
      .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
      .trim()
      .min(1)
      .max(240)
      .optional(),
    content: z
      .string()
      .max(512 * 1024)
      .optional(),
    body: z.string().max(60000).optional(),
    number: positive.optional(),
    line: positive.optional(),
    side: z.enum(["LEFT", "RIGHT"]).optional(),
    commentId: positive.optional(),
    threadId: z.string().min(1).max(256).optional(),
    resolved: z.boolean().optional(),
    event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]).optional(),
  })
  .superRefine((input, ctx) => {
    const { action } = input;
    const invalid = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    if (input.impact && action !== "createProposal") {
      invalid("Only new proposals can set release metadata");
    }
    if (
      input.release &&
      (input.branch ||
        input.base ||
        input.sha ||
        !["tree", "read"].includes(action))
    ) {
      invalid(
        "System versions are read-only and cannot be combined with branches"
      );
    }
    if (input.create !== undefined && action !== "commit") {
      invalid("Only commits can create specifications");
    }
    if (input.status && action !== "transition") {
      invalid("Only a proposal transition can change delivery status");
    }
    if (action === "createProposal") {
      if (
        !input.impact ||
        input.impact.additionalIssues?.includes(input.ticket!)
      ) {
        invalid("Include release impact and distinct Linear issues");
      }
      if (
        !input.ticket ||
        !input.title ||
        !input.body?.trim() ||
        input.body.length > 4000
      ) {
        invalid("Include a change title, Linear ticket and reason");
      }
      if (input.branch !== undefined || input.base !== undefined) {
        invalid("A proposal always starts from the published version");
      }
      return;
    }
    if (action === "branches") {
      return;
    }
    if (!input.branch && !input.release) {
      invalid("Choose a branch");
    }
    if (action === "read" || action === "tree" || action === "review") {
      if (action === "read" && !input.path) {
        invalid("Choose a specification");
      }
      return;
    }
    if (input.branch === "main") {
      invalid("Main is read-only");
    }
    if (action === "createBranch") {
      if (isProposalBranch(input.branch)) {
        invalid("Use a change proposal for this namespace");
      }
      return;
    }
    if (action === "transition") {
      if (!input.status || !input.sha || !isProposalBranch(input.branch)) {
        invalid("Choose a proposal, revision and delivery step");
      }
      return;
    }
    if (action === "openPR" || action === "commit") {
      if (
        action === "commit" &&
        isProposalBranch(input.branch) &&
        (input.body !== undefined ||
          /^(?:Change-Proposal|Linear-Issue|Requirement|Semver|Component|Feature-Flag|Depends-On)\s*:/i.test(
            input.title ?? ""
          ))
      ) {
        invalid("Proposal trailers are generated from release metadata");
      }
      if (!input.title) {
        invalid("A title is required");
      }
      if (
        action === "commit" &&
        (!input.sha || !input.path || input.content === undefined)
      ) {
        invalid("Missing file or base revision");
      } else if (action === "commit" && input.content !== undefined) {
        try {
          const doc = parseSpecification(input.content);
          if (input.create && doc.approved) {
            invalid("New specifications must be proposed before approval.");
          }
        } catch (error) {
          invalid(
            error instanceof Error ? error.message : "Invalid specification"
          );
        }
      }
      return;
    }
    if (!input.number || !input.sha) {
      invalid("Missing pull request or head revision");
    }
    if (
      action === "submitReview" &&
      (!input.event || (input.event !== "APPROVE" && !input.body?.trim()))
    ) {
      invalid("Include a review decision and feedback");
    }
    if (
      action === "comment" &&
      (!input.body?.trim() ||
        (!input.commentId && (!input.path || !input.line)))
    ) {
      invalid("Choose a changed line or reply to a comment");
    }
    if (
      action === "resolveThread" &&
      (!input.threadId || input.resolved === undefined)
    ) {
      invalid("Choose a review thread");
    }
  });

export const room = z.strictObject({
  branch: proposal,
  path: specPath,
  sha,
  update: z.base64().max(2 * 1024 * 1024),
  vector: z.base64().max(65536),
});
