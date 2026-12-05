import {
  calculateBill,
  couponOff,
  couponOffText,
  couponProblem,
  formatINR,
  loyaltyProblem,
  loyaltyReason,
  maxRedeemablePoints,
  phoneDigits,
  pointsValuePaise,
  type CouponView,
  type LoyaltyAccount,
  type OrderSnapshot,
  type OutletConfig,
} from "@dinepos/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Gift, Percent, Printer, Ticket, UserRound, X } from "lucide-react";
import { useState } from "react";
import { ApiError } from "../api/client.js";
import { useApp } from "../app-context.js";
import { Modal } from "../components/Modal.js";
import { bpToPercentText, percentToBp, rupeesToPaise } from "./money-input.js";
import type { OrderSession } from "./order-session.js";

const REASONS = [
  "Regular guest",
  "Staff meal",
  "Manager approval",
  "Service delay",
];

/**
 * Print bill (F9). The preview uses the shared calculator with the outlet settings; the printed figures are the
 * server's (same code, server-side). Enter prints, Esc cancels.
 */
export function PrintBillDialog({
  order,
  config,
  session,
  onDone,
  onClose,
}: {
  order: OrderSnapshot;
  config: OutletConfig;
  session: OrderSession;
  onDone: (billNo: string, warning?: string) => void;
  onClose: () => void;
}) {
  const { api } = useApp();
  // Discount, or a coupon code (Settings › Coupons, as quickPOS): a coupon is the bill discount
  const [mode, setMode] = useState<"discount" | "coupon" | "points">("discount");
  const loyaltyOn = config["loyalty.settings"].enabled;
  const [pointsText, setPointsText] = useState("");
  const [code, setCode] = useState("");
  const [coupon, setCoupon] = useState<{
    view: CouponView;
    today: string;
  } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [kind, setKind] = useState<"pct" | "amount">("pct");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [service, setService] = useState(false);
  // a takeaway / delivery order already knows who it is for
  const [guest, setGuest] = useState({
    name: order.customer?.name ?? "",
    phone: order.customer?.phone ?? "",
    gstin: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed =
    mode !== "discount"
      ? 0
      : kind === "pct"
        ? percentToBp(value)
        : rupeesToPaise(value);
  const scRate = config["bill.serviceChargeBp"];
  const fired = order.items.filter((i) => i.status === "fired");
  let preview: ReturnType<typeof calculateBill> | null = null;
  let previewError: string | null =
    parsed === null
      ? kind === "pct"
        ? "Enter a percentage up to 100."
        : "Enter an amount in rupees."
      : null;
  const billLines = fired.map((i) => ({
    id: i.id,
    qty: i.qty,
    unitPricePaise: i.unitPricePaise,
    taxRateBp: i.taxRateBp,
    addons: i.addons,
  }));
  const calcOptions = {
    serviceChargeBp: service ? scRate : 0,
    roundOffStep: config["bill.roundOffStep"],
    roundOffTie: config["bill.roundOffTie"],
  };
  // the coupon on this bill: what it takes off, or why it cannot be used (the server checks again when printing)
  let couponOffPaise = 0;
  let couponIssue: string | null = null;
  if (mode === "coupon" && coupon) {
    const before = calculateBill(billLines, { ...calcOptions, discount: null });
    couponIssue = couponProblem(
      coupon.view,
      coupon.view.uses,
      coupon.today,
      before.total,
    );
    if (!couponIssue) couponOffPaise = couponOff(coupon.view, before.subtotal);
  }
  // Loyalty points (Settings › Coupons › Loyalty points) for the guest's mobile: the bill discount, before GST
  const guestDigits = phoneDigits(guest.phone);
  const account = useQuery({
    queryKey: ["loyalty", guestDigits],
    queryFn: () => api.get<LoyaltyAccount>(`/v1/loyalty/${guestDigits}`),
    enabled: mode === "points" && !!guestDigits && guestDigits.length >= 6,
  });
  const points = /^\d+$/.test(pointsText.trim()) ? Number(pointsText) : null;
  let pointsOffPaise = 0;
  let pointsIssue: string | null = null;
  let pointsMax = 0;
  if (mode === "points" && account.data) {
    const s = account.data.settings;
    const before = calculateBill(billLines, { ...calcOptions, discount: null });
    pointsMax = maxRedeemablePoints(account.data.balance, before.subtotal, s);
    if (points) {
      pointsIssue = loyaltyProblem(points, account.data.balance, before.subtotal, s);
      // more than the balance may be this bill's own points (printing it again), so the server decides that one
      if (!pointsIssue || points > account.data.balance) pointsOffPaise = pointsValuePaise(points, s);
    }
  }
  const pointsBlocks =
    mode === "points" &&
    (!account.data ||
      !points ||
      (Boolean(pointsIssue) && points <= account.data.balance));
  const discountOff = couponOffPaise > 0 ? couponOffPaise : pointsOffPaise;
  if (parsed !== null) {
    try {
      const typed =
        parsed > 0
          ? kind === "pct"
            ? ({ kind: "pct", valueBp: parsed } as const)
            : ({ kind: "amount", valuePaise: parsed } as const)
          : null;
      preview = calculateBill(billLines, {
        ...calcOptions,
        discount:
          discountOff > 0
            ? { kind: "amount", valuePaise: discountOff }
            : typed,
      });
    } catch {
      previewError = "The discount is more than the bill.";
    }
  }
  // A typed code not applied yet, or a coupon that cannot be used, stops the print. "Used up" may be this bill's own
  // use (printing it again after more items), so the server decides that one.
  const couponBlocks =
    mode === "coupon" &&
    (coupon
      ? Boolean(couponIssue) && coupon.view.status !== "used_up"
      : code.trim() !== "");

  const applyCoupon = async () => {
    const c = code.trim().toUpperCase();
    if (c.length < 3) return setCouponError("Type the coupon code.");
    setCouponError(null);
    try {
      const r = await api.get<{ coupon: CouponView; today: string }>(
        `/v1/coupons/${encodeURIComponent(c)}`,
      );
      setCoupon({ view: r.coupon, today: r.today });
    } catch (e) {
      setCoupon(null);
      setCouponError(
        e instanceof ApiError ? e.message : "Could not check the coupon.",
      );
    }
  };
  const needsReason = (parsed ?? 0) > 0 && !reason.trim();

  const submit = async () => {
    if (!preview || needsReason || couponBlocks || pointsBlocks || busy) return;
    setBusy(true);
    setError(null);
    try {
      const customer =
        guest.name || guest.phone || guest.gstin
          ? {
              name: guest.name.trim() || null,
              phone: guest.phone.trim() || null,
              gstin: guest.gstin.trim() || null,
            }
          : null;
      const res = await session.run<{ billNo: string; warning?: string }>(
        "PrintBill",
        {
          discount:
            (parsed ?? 0) > 0
              ? { kind, value: parsed, reason: reason.trim() }
              : null,
          coupon: mode === "coupon" && coupon ? coupon.view.code : null,
          loyaltyPoints: mode === "points" && points ? points : null,
          serviceCharge: service ? { enabled: true } : null,
          customer,
        },
      );
      onDone(res.result.billNo, res.result.warning);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not print the bill.");
      setBusy(false);
    }
  };

  const row = (label: string, amount: number, strong = false) => (
    <div
      className={`flex items-baseline justify-between ${strong ? "mt-2 border-t border-dashed border-border pt-3 text-xl font-bold text-primary" : "text-sm"}`}
    >
      <span className={strong ? "text-base text-foreground" : "text-muted-foreground"}>{label}</span>
      <span className="tabular-nums">
        {amount < 0 ? `-${formatINR(-amount)}` : formatINR(amount)}
      </span>
    </div>
  );

  return (
    <Modal title="Print bill" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div
          className={`seg mb-4 grid w-full ${loyaltyOn ? "grid-cols-3" : "grid-cols-2"}`}
          role="tablist"
          aria-label="Coupon or discount"
        >
          {(
            [
              ["discount", "Discount"],
              ["coupon", "Coupon code"],
              ...(loyaltyOn ? ([["points", "Points"]] as const) : []),
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className="seg-item flex items-center justify-center gap-1.5"
              onClick={() => setMode(m)}
            >
              {m === "discount" ? <Percent className="h-4 w-4" /> : m === "coupon" ? <Ticket className="h-4 w-4" /> : <Gift className="h-4 w-4" />}
              {label}
            </button>
          ))}
        </div>
        {mode === "points" ? (
          <fieldset className="mb-3 space-y-2">
            <legend className="sr-only">Loyalty points</legend>
            <input
              autoFocus
              className="input w-full"
              aria-label="Guest mobile for points"
              placeholder="Guest's mobile number"
              inputMode="tel"
              value={guest.phone}
              onChange={(e) => setGuest({ ...guest, phone: e.target.value })}
            />
            {!guestDigits || guestDigits.length < 6 ? (
              <p className="text-sm text-muted-foreground">Type the guest&apos;s mobile to see their points.</p>
            ) : account.isError ? (
              <p role="alert" className="text-sm font-semibold text-danger">
                {account.error instanceof ApiError ? account.error.message : "Could not check the points."}
              </p>
            ) : !account.data ? (
              <p className="text-sm text-muted-foreground">Checking points…</p>
            ) : (
              <>
                <div className="flex items-center gap-2 rounded-lg border border-primary bg-accent p-2 text-sm text-primary">
                  <Gift className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <b>{account.data.balance}</b> points · worth{" "}
                    {formatINR(pointsValuePaise(account.data.balance, account.data.settings))}
                  </span>
                  <span className="text-xs text-muted-foreground">up to {pointsMax} on this bill</span>
                </div>
                <div className="flex gap-2">
                  <input
                    className="input flex-1 text-right font-semibold tabular-nums"
                    inputMode="numeric"
                    aria-label="Points to redeem"
                    placeholder={`Points (at least ${account.data.settings.minRedeemPoints})`}
                    value={pointsText}
                    onChange={(e) => setPointsText(e.target.value.replace(/\D/g, ""))}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={pointsMax < account.data.settings.minRedeemPoints}
                    onClick={() => setPointsText(String(pointsMax))}
                  >
                    Use {pointsMax}
                  </button>
                </div>
                {pointsIssue ? (
                  <p role="alert" className="text-sm font-semibold text-danger">
                    {pointsIssue}
                  </p>
                ) : null}
              </>
            )}
          </fieldset>
        ) : mode === "coupon" ? (
          <fieldset className="mb-3">
            <legend className="sr-only">Coupon code</legend>
            {coupon ? (
              <div
                className={`flex items-center gap-2 rounded-lg border p-2 text-sm ${couponIssue ? "border-danger/40 text-danger" : "border-primary bg-accent text-primary"}`}
              >
                <Ticket className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <b className="font-mono">{coupon.view.code}</b> ·{" "}
                  {couponOffText(coupon.view)}
                  {coupon.view.description ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · {coupon.view.description}
                    </span>
                  ) : null}
                </span>
                <span className="font-semibold tabular-nums">
                  {couponIssue
                    ? "not applied"
                    : `-${formatINR(couponOffPaise)}`}
                </span>
                <button
                  type="button"
                  className="rounded p-1 text-muted-foreground hover:text-danger"
                  aria-label="Remove coupon"
                  onClick={() => {
                    setCoupon(null);
                    setCode("");
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  autoFocus
                  className="input flex-1 font-mono uppercase"
                  aria-label="Coupon code"
                  placeholder="e.g. SAVE10"
                  maxLength={20}
                  value={code}
                  onChange={(e) =>
                    setCode(
                      e.target.value
                        .replace(/[^A-Za-z0-9-]/g, "")
                        .toUpperCase(),
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void applyCoupon();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void applyCoupon()}
                >
                  Apply
                </button>
              </div>
            )}
            {couponIssue ? (
              <p
                role="alert"
                className="mt-1 text-sm font-semibold text-danger"
              >
                {couponIssue}
              </p>
            ) : null}
            {couponError ? (
              <p
                role="alert"
                className="mt-1 text-sm font-semibold text-danger"
              >
                {couponError}
              </p>
            ) : null}
          </fieldset>
        ) : (
          <fieldset className="mb-4">
            <legend className="sr-only">Discount</legend>
            <div className="flex gap-2">
              <div
                role="radiogroup"
                aria-label="Discount type"
                className="seg h-11"
              >
                {(["pct", "amount"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className="seg-item h-9 w-10 px-0 text-base"
                  >
                    {k === "pct" ? "%" : "₹"}
                  </button>
                ))}
              </div>
              <input
                data-autofocus
                className="input h-11 w-28 rounded-xl text-right text-base font-semibold tabular-nums"
                inputMode="decimal"
                aria-label={
                  kind === "pct" ? "Discount percent" : "Discount amount"
                }
                placeholder="0"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <input
                className="input h-11 flex-1 rounded-xl"
                list="discount-reasons"
                aria-label="Discount reason"
                placeholder="Reason (needed for a discount)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <datalist id="discount-reasons">
                {REASONS.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </div>
            {kind === "pct" ? (
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Quick discount">
                {["5", "10", "15", "20"].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setValue(value === p ? "" : p)}
                    className={`h-8 rounded-full border px-3 text-xs font-semibold transition-colors ${value === p ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground/70 hover:bg-secondary"}`}
                  >
                    {p}%
                  </button>
                ))}
              </div>
            ) : null}
          </fieldset>
        )}

        <label
          className={`mb-3 flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm font-semibold transition-colors ${service ? "border-primary bg-primary/5" : "border-border hover:bg-secondary"} ${scRate ? "" : "cursor-default opacity-50"}`}
        >
          <input
            type="checkbox"
            checked={service}
            disabled={!scRate}
            onChange={(e) => setService(e.target.checked)}
          />
          Add service charge{" "}
          {scRate
            ? `(${bpToPercentText(scRate)}%)`
            : "(not set up)"}
        </label>

        <details className="group mb-4 rounded-xl border border-border px-3 py-2.5">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <UserRound className="h-4 w-4 text-muted-foreground" />
            Guest details
            <span className="font-normal text-muted-foreground">(optional)</span>
            <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <input
              className="input"
              aria-label="Guest name"
              placeholder="Name"
              value={guest.name}
              onChange={(e) => setGuest({ ...guest, name: e.target.value })}
            />
            <input
              className="input"
              aria-label="Guest phone"
              placeholder="Phone"
              value={guest.phone}
              onChange={(e) => setGuest({ ...guest, phone: e.target.value })}
            />
            <input
              className="input col-span-2 uppercase"
              aria-label="Guest GSTIN"
              placeholder="GSTIN"
              maxLength={15}
              value={guest.gstin}
              onChange={(e) =>
                setGuest({ ...guest, gstin: e.target.value.toUpperCase() })
              }
            />
          </div>
        </details>

        <div
          className="space-y-1.5 rounded-xl border border-border bg-background p-4"
          aria-label="Bill preview"
        >
          {preview ? (
            <>
              {row("Subtotal", preview.subtotal)}
              {preview.discount
                ? row(
                    couponOffPaise > 0 && coupon
                      ? `Coupon ${coupon.view.code}`
                      : pointsOffPaise > 0 && points
                        ? loyaltyReason(points)
                        : "Discount",
                    -preview.discount,
                  )
                : null}
              {preview.serviceCharge
                ? row("Service charge", preview.serviceCharge)
                : null}
              {row("GST", preview.totalTax)}
              {preview.roundOff ? row("Round off", preview.roundOff) : null}
              {row("Total", preview.total, true)}
            </>
          ) : (
            <p className="font-semibold text-danger">{previewError}</p>
          )}
        </div>

        {needsReason ? (
          <p className="mt-2 text-sm font-semibold text-danger">
            Pick or type a reason for the discount.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-sm font-semibold text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-5 grid grid-cols-[1fr_2fr] gap-2">
          <button type="button" className="btn h-11 rounded-xl" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary h-11 rounded-xl text-base shadow-sm"
            disabled={!preview || needsReason || couponBlocks || pointsBlocks || busy}
          >
            <Printer className="h-5 w-5" />
            {busy ? "Printing…" : "Print bill"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
