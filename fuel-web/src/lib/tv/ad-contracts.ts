/** Request contracts for the ads library (zod). */
import { z } from "zod";

const url = z.string().url().max(2000);
const optionalInt = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullable().optional().transform((v) => v ?? null);

export const adKindSchema = z.enum(["IMAGE", "VIDEO"]);
export const adFormatSchema = z.enum(["FULLSCREEN", "L_SHAPE"]);

export const adInputSchema = z
  .object({
    name: z.string().trim().min(1, "Give the ad a name.").max(120),
    kind: adKindSchema,
    format: adFormatSchema,
    mediaUrl: url,
    thumbnailUrl: url.nullable().optional().transform((v) => v ?? null),
    width: optionalInt(1, 10000),
    height: optionalInt(1, 10000),
    /** VIDEO: its own length. IMAGE: default seconds on screen (10 when omitted). */
    durationSeconds: optionalInt(1, 3600),
  })
  .superRefine((value, ctx) => {
    if (value.format === "L_SHAPE" && value.kind !== "IMAGE") {
      ctx.addIssue({ code: "custom", path: ["kind"], message: "L-shape ads must be images." });
    }
    if (value.kind === "VIDEO" && !value.durationSeconds) {
      ctx.addIssue({ code: "custom", path: ["durationSeconds"], message: "A video ad needs its length in seconds." });
    }
  });

export type AdInput = z.infer<typeof adInputSchema>;

export const adPatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
  /** Images only: the default seconds on screen. */
  durationSeconds: z.number().int().min(1).max(3600).optional(),
});

export type AdPatch = z.infer<typeof adPatchSchema>;

export const adListQuerySchema = z.object({
  format: adFormatSchema.optional(),
  kind: adKindSchema.optional(),
  active: z.enum(["true", "false"]).optional(),
});

export type AdListQuery = z.infer<typeof adListQuerySchema>;