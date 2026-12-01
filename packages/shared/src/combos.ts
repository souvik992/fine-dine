// Combos (product owner, 2026-12-01): a menu item sold at its own price and GST rate that brings several dishes. Its
// groups are either fixed (every dish in it always comes) or a choice ("choose 1 of 4 starters"). Pure: the server,
// the billing screen, the captain app and the online menu all decide with these.
import { z } from 'zod';
import { ulidSchema } from './schemas/envelope.js';

/** One dish a combo group offers: the dish (and its size), how many come, and the extra charged when it is chosen. */
export interface MenuComboOption {
  id: string;
  itemId: string;
  variantId?: string;
  /** "Butter Naan", "Tandoori Chicken (Half)". */
  name: string;
  qty: number;
  extraPaise: number;
}

export interface MenuComboGroup {
  id: string;
  name: string;
  /** Fixed: every option comes with the combo, nothing to choose. */
  fixed: boolean;
  minSelect: number;
  maxSelect: number;
  options: MenuComboOption[];
}

const name = z.string().trim().min(1).max(80);

/** A combo as Settings › Menu saves it (UpsertMenuItem.combo). Option ids stay stable: online orders name them. */
export const comboSchema = z
  .object({
    groups: z
      .array(
        z
          .object({
            id: ulidSchema,
            name,
            fixed: z.boolean(),
            minSelect: z.number().int().min(0).max(20).default(1),
            maxSelect: z.number().int().min(1).max(20).default(1),
            options: z
              .array(
                z
                  .object({
                    id: ulidSchema,
                    itemId: ulidSchema,
                    variantId: ulidSchema.nullable().default(null),
                    qty: z.number().int().min(1).max(20).default(1),
                    extraPaise: z.number().int().min(0).max(100_000_000).default(0),
                  })
                  .strict(),
              )
              .min(1)
              .max(30),
          })
          .strict()
          .refine((g) => g.fixed || g.minSelect <= g.maxSelect, { message: 'choose at least cannot be more than at most', path: ['minSelect'] })
          .refine((g) => g.fixed || g.minSelect <= g.options.length, { message: 'not enough dishes to choose from', path: ['minSelect'] }),
      )
      .min(1)
      .max(10),
  })
  .strict()
  .refine((c) => new Set(c.groups.flatMap((g) => g.options.map((o) => o.id))).size === c.groups.reduce((n, g) => n + g.options.length, 0), {
    message: 'option ids must be unique',
    path: ['groups'],
  });

export type ComboInput = z.infer<typeof comboSchema>;

/** True when the combo asks the cashier to choose something. */
export const comboHasChoices = (groups: readonly MenuComboGroup[] | undefined): boolean => (groups ?? []).some((g) => !g.fixed);

export interface ComboPick {
  /** Every dish the combo brings for one combo: the fixed ones and the chosen ones. */
  components: Array<{ option: MenuComboOption; groupId: string }>;
  /** Extra per combo for premium choices. */
  extraPaise: number;
}

/**
 * Checks a choice for one combo (option ids, each at most once) against its groups: every choice group gets between
 * its min and max, nothing from fixed groups or other combos. Returns the dishes, or the problem in plain words.
 */
export function pickCombo(groups: readonly MenuComboGroup[], chosenOptionIds: readonly string[]): ComboPick | { problem: string } {
  if (new Set(chosenOptionIds).size !== chosenOptionIds.length) return { problem: 'A dish is chosen twice.' };
  const chosen = new Set(chosenOptionIds);
  const components: ComboPick['components'] = [];
  let extraPaise = 0;
  let used = 0;
  for (const g of groups) {
    if (g.fixed) {
      for (const o of g.options) {
        if (chosen.has(o.id)) return { problem: `${o.name} always comes with it; it is not chosen.` };
        components.push({ option: o, groupId: g.id });
      }
      continue;
    }
    const picked = g.options.filter((o) => chosen.has(o.id));
    used += picked.length;
    if (picked.length < g.minSelect || picked.length > g.maxSelect) {
      const want = g.minSelect === g.maxSelect ? `${g.minSelect}` : `${g.minSelect} to ${g.maxSelect}`;
      return { problem: `${g.name}: choose ${want}.` };
    }
    for (const o of picked) {
      components.push({ option: o, groupId: g.id });
      extraPaise += o.extraPaise;
    }
  }
  if (used !== chosen.size) return { problem: 'That choice is not part of this combo.' };
  return { components, extraPaise };
}

/** Picks one option of a group: a one-choice group swaps, a many-choice group adds until full; again unpicks it. */
export function toggleComboOption(groups: readonly MenuComboGroup[], chosen: readonly string[], groupId: string, optionId: string): string[] {
  const g = groups.find((x) => x.id === groupId);
  if (!g || g.fixed) return [...chosen];
  if (chosen.includes(optionId)) return chosen.filter((id) => id !== optionId);
  const inGroup = chosen.filter((id) => g.options.some((o) => o.id === id));
  if (g.maxSelect === 1) return [...chosen.filter((id) => !inGroup.includes(id)), optionId];
  if (inGroup.length >= g.maxSelect) return [...chosen];
  return [...chosen, optionId];
}

/** "2 x Butter Naan" (1 x is left out), for the bill and the cart. */
export const comboLine = (qty: number, name: string): string => (qty > 1 ? `${qty} x ${name}` : name);

/** Online menu ids (contract modifier groups): a combo's choice group and one option of it. */
export const ONLINE_COMBO_GROUP = 'cmbg:';
export const ONLINE_COMBO_OPTION = 'cmb:';
