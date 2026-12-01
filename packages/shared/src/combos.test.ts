import { describe, expect, it } from 'vitest';
import { comboHasChoices, comboLine, comboSchema, pickCombo, toggleComboOption, type MenuComboGroup } from './combos.js';
import { newId } from './ids.js';

const opt = (id: string, name: string, extraPaise = 0, qty = 1) => ({ id, itemId: `i-${id}`, name, qty, extraPaise });
const lunch: MenuComboGroup[] = [
  { id: 'fixed', name: 'Includes', fixed: true, minSelect: 0, maxSelect: 0, options: [opt('dal', 'Dal Makhani'), opt('naan', 'Butter Naan', 0, 2)] },
  { id: 'starter', name: 'Starter', fixed: false, minSelect: 1, maxSelect: 1, options: [opt('pt', 'Paneer Tikka'), opt('tc', 'Tandoori Chicken', 5000)] },
  { id: 'drink', name: 'Drink', fixed: false, minSelect: 0, maxSelect: 1, options: [opt('coke', 'Coke'), opt('lime', 'Fresh Lime Soda')] },
];

describe('combos', () => {
  it('fixed dishes always come; the chosen ones are added with their extra', () => {
    const r = pickCombo(lunch, ['tc', 'coke']);
    if ('problem' in r) throw new Error(r.problem);
    expect(r.components.map((c) => c.option.id)).toEqual(['dal', 'naan', 'tc', 'coke']);
    expect(r.extraPaise).toBe(5000);
  });

  it('each choice group needs its count; optional groups may stay empty', () => {
    expect(pickCombo(lunch, [])).toEqual({ problem: 'Starter: choose 1.' });
    expect(pickCombo(lunch, ['pt', 'tc'])).toEqual({ problem: 'Starter: choose 1.' });
    expect('components' in pickCombo(lunch, ['pt'])).toBe(true);
  });

  it('refuses fixed dishes, foreign ids and doubles', () => {
    expect(pickCombo(lunch, ['pt', 'dal'])).toEqual({ problem: 'Dal Makhani always comes with it; it is not chosen.' });
    expect(pickCombo(lunch, ['pt', 'nope'])).toEqual({ problem: 'That choice is not part of this combo.' });
    expect(pickCombo(lunch, ['pt', 'pt'])).toEqual({ problem: 'A dish is chosen twice.' });
  });

  it('knows when the cashier must choose', () => {
    expect(comboHasChoices(lunch)).toBe(true);
    expect(comboHasChoices([lunch[0]!])).toBe(false);
    expect(comboHasChoices(undefined)).toBe(false);
  });

  it('checks what Settings saves', () => {
    const o = () => ({ id: newId(), itemId: newId() });
    const ok = { groups: [{ id: newId(), name: 'Includes', fixed: true, options: [o()] }, { id: newId(), name: 'Starter', fixed: false, minSelect: 1, maxSelect: 1, options: [o(), o()] }] };
    expect(comboSchema.safeParse(ok).success).toBe(true);
    const bad = { groups: [{ id: newId(), name: 'Starter', fixed: false, minSelect: 3, maxSelect: 3, options: [o(), o()] }] };
    expect(comboSchema.safeParse(bad).success).toBe(false);
    const same = o();
    expect(comboSchema.safeParse({ groups: [{ id: newId(), name: 'A', fixed: true, options: [same, same] }] }).success).toBe(false);
    expect(comboSchema.safeParse({ groups: [] }).success).toBe(false);
  });

  it('picking: one-choice groups swap, many-choice groups fill up, fixed groups do nothing', () => {
    expect(toggleComboOption(lunch, [], 'starter', 'pt')).toEqual(['pt']);
    expect(toggleComboOption(lunch, ['pt', 'coke'], 'starter', 'tc')).toEqual(['coke', 'tc']);
    expect(toggleComboOption(lunch, ['pt'], 'starter', 'pt')).toEqual([]);
    expect(toggleComboOption(lunch, [], 'fixed', 'dal')).toEqual([]);
    const two: MenuComboGroup[] = [{ ...lunch[2]!, maxSelect: 2, options: [...lunch[2]!.options, opt('tea', 'Tea')] }];
    expect(toggleComboOption(two, ['coke', 'lime'], 'drink', 'tea')).toEqual(['coke', 'lime']);
  });

  it('prints a dish with its count', () => {
    expect(comboLine(2, 'Butter Naan')).toBe('2 x Butter Naan');
    expect(comboLine(1, 'Dal Makhani')).toBe('Dal Makhani');
  });
});
