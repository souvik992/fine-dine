# Bill and KOT templates (uploaded print designs)

An outlet can print its bills and kitchen tickets in its own layout by uploading a **template file**. These are
the same files quickPOS reads, so a design made for quickPOS works in DinePOS unchanged:

| What | Extension | `format` | Where | Largest file |
| --- | --- | --- | --- | --- |
| Bill template | `.tiffinreceipt` | `tiffin-receipt` | Settings › Bill design › Bill template | 64 KB |
| KOT template | `.tiffinkot` | `tiffin-kot` | Settings › KOT design › KOT template | 32 KB |

Without a template, DinePOS prints the standard bill (Settings › Bill design choices) and the standard KOT
(Settings › KOT design choices, `kot.display`). **Use standard layout** removes the template.

Examples (checked by the tests): `docs/print-designs/fine-dine.tiffinreceipt`,
`fine-dine-station.tiffinkot`, and two of quickPOS's own (`quickpos-*.tiffinreceipt`, `quickpos-*.tiffinkot`).

## Safety rules (why a design cannot break a bill)

- A template only **arranges** what the server already worked out with `calculateBill`. It cannot run code, add,
  round or tax anything; every amount is a server figure formatted for print.
- A bill template is refused unless it shows what a GST tax invoice needs: a `doc-title` block, `{{invoice.no}}`,
  `{{invoice.date}}` or `{{invoice.date-only}}`, `{{outlet.gstin}}`, an `items` block, the GST amounts (`tax-table`,
  or `gst` / `tax-total` in `totals`) and a `grand-total` block. The upload lists every problem in plain words.
- A KOT template needs exactly one `items` block.
- The renderer always adds the safety marks: SAMPLE, VOID (with the reason), DUPLICATE and "Part n of m" on bills
  (at `doc-title` and at the bottom); the KOT title and number (MODIFIED / CANCELLED / MOVED KOT), DUPLICATE,
  "Changes KOT n", the move notice and the reason on tickets (at `kot-title`, or at the top without one).
- The UPI QR never prints on a VOID bill. The WhatsApp QR prints where the template puts it (`"data": "whatsapp"`),
  or at the bottom, when Settings › Bill design has it on.
- `SetConfig` checks the file again on the server before saving (`bill.design` / `kot.design`, see
  `apps/server/src/commands/print-designs.ts`). If a stored template ever stops reading (e.g. after an update),
  bills and KOTs print in the standard layout: printing never fails because of a design.
- A reprint uses the template in use at the time of the reprint (the figures come from the stored bill).

## File layout

```json
{ "format": "tiffin-receipt", "version": 1, "name": "My bill", "description": "optional", "money": { "symbol": "Rs" },
  "blocks": [ { "type": "doc-title" }, … ] }
```

`money.symbol` is one of `""`, `Rs`, `Rs.`, `INR`, `₹` (₹ prints as "Rs": thermal printers have no ₹ in text mode).
KOT files have no `money`.

Text in `text`, `field`, `info-table` and `qr` blocks may use placeholders like `{{table.label}}`. A line whose
placeholders are all empty is left out (so `"FSSAI {{outlet.fssai}}"` disappears when there is no FSSAI number).
Most blocks take `align` (`left` / `center` / `right`), `bold` (true/false), `size` (`normal` / `tall` / `wide` /
`big`) and `if` (a placeholder name: the block prints only when it has a value).

### Bill blocks

| Block | Settings | Prints |
| --- | --- | --- |
| `text` | `text` | A line (multi-line values keep their lines) |
| `field` | `label`, `value` | Label on the left, value on the right |
| `info-table` | `columns` (2–6 of `{label, value}`), `rule` | Labels on one line, values under them |
| `rule` | `char` (`- = * _ . ~ #`) | A full-width line |
| `blank` | `lines` (1–5) | Empty lines |
| `doc-title` | style | TAX INVOICE / SAMPLE, and VOID, DUPLICATE, Part n of m |
| `logo` | — | The logo from Settings › Bill design |
| `items` | `columns`, `header`, `modifiers` | The dishes; columns `sno name qty rate amount hsn gst` (`width` 2–30 or `"*"`, `align`, `label`; `decimals` on qty). Must show `name` and `amount` |
| `totals` | `rows` | Any of `subtotal discount service-charge taxable gst cess roundoff tax-total total-qty`, each optionally `{ "row": …, "label": … }` |
| `grand-total` | `label`, style | The bill total (tall and bold unless set) |
| `tax-table` | — | GST by rate: taxable, CGST, SGST (or IGST) |
| `qr` | `data` (`upi`, `whatsapp` or text), `size` 3–8 | A QR code |
| `footer` | style | The footer lines from Settings › Bill design |
| `payments` | `change` | Nothing in DinePOS: a bill prints before it is paid (kept so quickPOS files load) |

DinePOS notes: `hsn` prints empty (dishes' HSN is not on order lines yet); `cess` prints nothing; `gst` shows each
dish's rate (bills printed before this feature have none).

### Bill placeholders

quickPOS's: `outlet.name`, `outlet.address`, `outlet.phone`, `outlet.gstin`, `outlet.fssai`, `invoice.no`,
`invoice.date`, `invoice.date-only`, `invoice.time`, `invoice.token` (takeaway / delivery ticket number),
`invoice.against` (empty), `invoice.buyer-gstin`, `invoice.total`, `invoice.items`, `cashier.name`,
`customer.name`, `customer.phone`, `order.channel` ("Online" or empty).

DinePOS's: `outlet.header` (lines under the name), `table.label`, `table.area`, `order.covers`, `captain.name`,
`order.type` (Dine-in, Takeaway, Delivery, Online), `order.ref` (online or takeaway number), `customer.address`,
`bill.part` ("Part 1 of 2" on split bills).

### KOT blocks

`text`, `field`, `rule`, `blank` as above; `kot-title` (the safety marks, big and bold unless styled); `items`
(`size`, `bold`, `modifiers`, `notes`): the dishes grouped by course, add-ons and notes under each.

### KOT placeholders

quickPOS's: `outlet.name`, `kot.token`, `kot.station`, `kot.token-station`, `kot.no`, `kot.date`, `kot.date-only`,
`kot.time`, `kot.items`, `kot.qty`, `order.no` (table or order number), `order.type` (DINE-IN, TAKEAWAY, DELIVERY,
ONLINE), `order.channel`, `order.note`, `online.no`, `customer.name` and `customer.phone` (empty on DinePOS
tickets), `cashier.name` (the captain).

DinePOS's: `kot.kind` (KOT, MODIFIED KOT…), `table.label`, `table.area`, `order.covers`, `captain.name`.

## Standard KOT choices (`kot.display`)

Without a KOT template: dish size (normal, tall, big), a line at the top, and show or hide the restaurant name,
order type, table and area, covers, captain, time and date, course headings, add-ons, notes, and an item / quantity
count. The defaults print the ticket exactly as before. Settings › KOT design has a live preview at 80 and 58 mm
(`POST /v1/kot-preview`, like `POST /v1/bill-preview`; both accept an unsaved template and answer 400 with the list
of problems when it cannot be used).
