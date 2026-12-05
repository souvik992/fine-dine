/** Indian food-type symbol: square outline with a dot, green veg, amber egg, red non-veg. Has a text label for screen readers. */
export function VegMark({ veg, egg = false }: { veg: boolean; egg?: boolean }) {
  const kind = veg ? 'veg' : egg ? 'egg' : 'nonveg';
  const color = `var(--${kind})`;
  return (
    <span
      role="img"
      aria-label={veg ? 'Veg' : egg ? 'Egg' : 'Non-veg'}
      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border-2"
      style={{ borderColor: color }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
    </span>
  );
}
