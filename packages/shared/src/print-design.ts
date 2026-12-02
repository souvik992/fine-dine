// Print designs (Settings › Bill design and Settings › Kitchen): uploaded bill and KOT design files (the quickPOS
// formats, .tiffinreceipt and .tiffinkot) and the KOT switches. The server checks a design's content with the readers
// in @dinepos/printing before it is saved (SetConfig); here only the envelope is checked.
import { z } from 'zod';

/** An uploaded design file as stored in config: the file's text and what the settings page shows about it. */
export const printDesignSchema = z
  .object({
    /** The design's own name and description (from the file; the server fills them in). */
    name: z.string().trim().min(1).max(60),
    description: z.string().max(300).nullable(),
    /** The file it came from, e.g. "spice-garden.tiffinreceipt". */
    fileName: z.string().trim().min(1).max(120),
    /** The file's text (JSON). Bill designs are at most 64 KB, KOT designs 32 KB. */
    text: z.string().min(2).max(64 * 1024),
    /** ISO time it was uploaded (the server sets it). */
    uploadedAt: z.string().max(40),
  })
  .strict();

export type PrintDesign = z.infer<typeof printDesignSchema>;

/** The standard KOT's options (Settings › Kitchen › KOT design). Defaults print the ticket as before. */
export const kotDisplaySchema = z
  .object({
    /** Dish lines: normal, tall (double height) or big (double width and height, fewer characters a line). */
    itemSize: z.enum(['normal', 'tall', 'big']).default('normal'),
    /** The restaurant name at the top. */
    showOutletName: z.boolean().default(false),
    /** A line of your own at the top, e.g. "Kitchen copy". */
    headerLine: z.string().trim().max(32).default(''),
    /** DINE-IN / TAKEAWAY / DELIVERY / ONLINE next to the station. */
    showOrderType: z.boolean().default(true),
    /** Table, area and covers. */
    showTable: z.boolean().default(true),
    showCovers: z.boolean().default(true),
    showCaptain: z.boolean().default(true),
    /** Time and date the ticket was sent. */
    showTime: z.boolean().default(true),
    /** "Course 2" headings when a ticket has more than one course. */
    showCourses: z.boolean().default(true),
    /** Add-ons and choices under each dish. */
    showAddons: z.boolean().default(true),
    /** The note on each dish ("less spicy") and the order's note. */
    showNotes: z.boolean().default(true),
    /** "Items 4 · Qty 7" at the bottom. */
    showItemCount: z.boolean().default(false),
  })
  .strict();

export type KotDisplay = z.infer<typeof kotDisplaySchema>;

export const DEFAULT_KOT_DISPLAY: KotDisplay = kotDisplaySchema.parse({});
