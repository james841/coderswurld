"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Lock, MessageCircle, Plus, Printer, ReceiptText, RotateCcw, Send, Undo2, X } from "lucide-react";

import { ReceiptSheet, type ReceiptSheetData } from "@/components/receipt/ReceiptSheet";
import { formatNaira } from "@/lib/money";
import { PAYMENT_METHOD_LABELS } from "@/lib/constants";
import { receiptPhones, type ReceiptDesign, type ReceiptWidth } from "@/lib/receiptDesign";
import { printReceipt } from "@/lib/printReceipt";

/** The receipt on screen in this dialog. */
const sheetEl = () => document.querySelector<HTMLElement>(".print-root .receipt-sheet");

export interface ReceiptData extends ReceiptSheetData {
  soldAt: string;
}

/**
 * After a sale: what the cashier needs at a glance (paid, change to give back),
 * the receipt exactly as it will print, and three ways on: print, WhatsApp,
 * or straight to the next customer.
 *
 * Keys: Enter = new sale, P = print, W = WhatsApp, Esc = close.
 */
export default function Receipt({
  data,
  org,
  branch,
  settings,
  design,
  onClose,
  mode = "sale",
  printedAt = null,
  canReprint = true,
  onPrinted,
  canReturn = false,
  returned = null,
  partReturn = null,
  onReturn,
}: {
  data: ReceiptData;
  org: { name: string; timezone: string; phone: string | null; address?: string | null; logoUrl: string | null };
  branch: { name: string; code: string };
  settings: {
    receiptWidth: ReceiptWidth;
    receiptHeader: string | null;
    receiptFooter: string;
    receiptShowLogo: boolean;
    receiptShowCashier: boolean;
    receiptAutoPrint: boolean;
  };
  design: ReceiptDesign;
  onClose: () => void;
  /** "sale": just paid. "view": opened again from My sales. */
  mode?: "sale" | "view";
  /** When this receipt was first printed on this till, if it has been. */
  printedAt?: string | null;
  /** Admins and managers may print a receipt again. Cashiers print once. */
  canReprint?: boolean;
  /** Called each time the receipt is sent to print. */
  onPrinted?: () => void;
  /** Admins and managers can return a receipt: goods back in stock. */
  canReturn?: boolean;
  /** Set when this receipt was returned. */
  returned?: { at: string | null; by: string | null } | null;
  /** Some items handed back later (by a manager). */
  partReturn?: { kobo: number; totalNowKobo: number } | null;
  /** Returns an error message, or null when it worked. */
  onReturn?: (reason: string) => Promise<string | null>;
}) {
  const [returning, setReturning] = useState(false);
  // Printed once already in this screen, or before (from My sales).
  const [printedHere, setPrintedHere] = useState(false);
  const alreadyPrinted = printedHere || Boolean(printedAt);
  // Looking back at a sale is view only for a cashier: no printing at all.
  const viewOnly = mode === "view" && !canReprint;
  const locked = viewOnly || (alreadyPrinted && !canReprint);
  const [lockNote, setLockNote] = useState(false);

  // A ref so the keyboard handler and auto-print always see the latest state.
  const stateRef = useRef({ locked, onPrinted });
  useEffect(() => {
    stateRef.current = { locked, onPrinted };
  });
  const doPrint = useCallback(() => {
    if (stateRef.current.locked) {
      setLockNote(true);
      return;
    }
    setPrintedHere(true);
    stateRef.current.onPrinted?.();
    void printReceipt(sheetEl());
  }, []);

  // Auto-print once, if the shop runs that way, right after a sale. A small
  // delay lets the sheet paint before the print dialog grabs it.
  const autoPrint = mode === "sale" && settings.receiptAutoPrint && !printedAt;
  useEffect(() => {
    if (!autoPrint) return;
    const id = window.setTimeout(doPrint, 300);
    return () => window.clearTimeout(id);
  }, [autoPrint, doPrint]);

  const stamp = useMemo(
    () =>
      new Intl.DateTimeFormat("en-NG", {
        timeZone: org.timezone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(data.soldAt)),
    [data.soldAt, org.timezone],
  );

  const [waOpen, setWaOpen] = useState(false);
  const [waPhone, setWaPhone] = useState("");
  const [waError, setWaError] = useState<string | null>(null);
  const waRef = useRef<HTMLInputElement>(null);

  function openWhatsApp() {
    setWaOpen(true);
    requestAnimationFrame(() => waRef.current?.focus());
  }

  function sendWhatsApp() {
    const number = toWhatsAppNumber(waPhone);
    if (!number) {
      setWaError("That number doesn't look right. Use 0803 123 4567 or +234 803 123 4567.");
      return;
    }
    const text = receiptText(data, org, branch, settings, design, stamp);
    // wa.me opens WhatsApp Desktop or WhatsApp Web on a computer, and the app on a phone.
    window.open(`https://wa.me/${number}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  }

  // Keyboard: quick hands at a busy counter.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      // The browser's own print (Ctrl+P) follows the same rule as the button.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        doPrint();
        return;
      }
      if (e.key === "Escape") onClose();
      else if (typing) return;
      else if (e.key === "Enter") {
        e.preventDefault();
        onClose();
      } else if (e.key.toLowerCase() === "p") doPrint();
      else if (e.key.toLowerCase() === "w") openWhatsApp();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, doPrint]);

  const onCredit = data.balanceKobo > 0;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-950/60 p-3 backdrop-blur-[2px] sm:p-6 ${
        locked ? "print:hidden" : ""
      }`}
    >
      <div className={`flex max-h-[calc(100dvh-1.5rem)] w-full ${
          settings.receiptWidth === "A4" ? "max-w-3xl" : "max-w-md"
        } flex-col overflow-hidden rounded-3xl bg-white shadow-2xl sm:max-h-[calc(100dvh-3rem)]`}>
        {/* ── Outcome ─────────────────────────────────────────────────── */}
        <div
          className={`texture-waves relative px-5 pb-5 pt-4 text-white ${
            mode === "view" ? "bg-navy-800" : onCredit ? "bg-brand-700" : "bg-good-700"
          }`}
        >
          <button
            type="button"
            onClick={onClose}
            className="absolute right-3 top-3 rounded-full p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white"
            aria-label="Close receipt"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
          <div className="flex items-center gap-2 text-sm font-semibold text-white/90">
            {mode === "view" ? <ReceiptText className="h-5 w-5" aria-hidden /> : <CheckCircle2 className="h-5 w-5" aria-hidden />}
            {mode === "view"
              ? `Receipt ${data.receiptNo ?? "(not sent yet)"} · ${stamp}`
              : onCredit
                ? "Sale saved, part on credit"
                : "Sale complete"}
            {data.offline ? <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs">Saved offline</span> : null}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-white/70">Total</p>
              <p className="tabular text-2xl font-bold">{formatNaira(data.totalKobo)}</p>
              <p className="text-xs text-white/75">{PAYMENT_METHOD_LABELS[data.paymentMethod]}</p>
            </div>
            {data.changeKobo > 0 ? (
              <div className="rounded-2xl bg-white px-3 py-2 text-ink-950">
                <p className="text-xs font-bold uppercase tracking-wider text-good-700">Give change</p>
                <p className="tabular text-2xl font-black">{formatNaira(data.changeKobo)}</p>
              </div>
            ) : onCredit ? (
              <div className="rounded-2xl bg-white px-3 py-2 text-ink-950">
                <p className="text-xs font-bold uppercase tracking-wider text-brand-700">Still owed</p>
                <p className="tabular text-2xl font-black">{formatNaira(data.balanceKobo)}</p>
              </div>
            ) : null}
          </div>
        </div>

        {/* ── The receipt, as it will print ───────────────────────────── */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-ink-100 px-4 py-5">
          <div className={`print-root mx-auto ${settings.receiptWidth === "A4" ? "w-full max-w-[186mm]" : "w-fit"}`}>
            <div className="shadow-[0_6px_20px_rgba(10,20,40,0.12)]">
              <ReceiptSheet data={data} org={org} branch={branch} settings={settings} design={design} stamp={stamp} />
              <div className="receipt-paper-edge" aria-hidden />
            </div>
          </div>
        </div>

        {/* ── WhatsApp: for when the printer is out of paper, or the customer prefers it. */}
        {waOpen ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendWhatsApp();
            }}
            className="border-t border-hairline px-4 pt-4"
          >
            <label htmlFor="wa-phone" className="text-xs font-bold uppercase tracking-wide text-ink-500">
              Customer&apos;s WhatsApp number
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="wa-phone"
                ref={waRef}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="0803 123 4567"
                value={waPhone}
                onChange={(e) => {
                  setWaPhone(e.target.value);
                  setWaError(null);
                }}
                className="input flex-1"
              />
              <button type="submit" className="btn btn-navy">
                <Send className="h-4 w-4" aria-hidden />
                Send
              </button>
            </div>
            <p className={`mt-1 text-xs ${waError ? "text-sell-700" : "text-ink-500"}`}>
              {waError ?? "Opens WhatsApp with the receipt typed out. Press send there."}
            </p>
          </form>
        ) : null}

        {/* ── Actions ─────────────────────────────────────────────────── */}
        {returned ? (
          <div className="flex items-start gap-2 border-t border-bad-100 bg-bad-50 px-4 py-2.5 text-sm text-bad-700">
            <Undo2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>
              <strong>Returned.</strong> The goods went back into stock and this is no longer counted as a sale
              {returned.by ? `. Returned by ${returned.by}` : ""}
              {returned.at
                ? ` on ${new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(returned.at))}`
                : ""}
              .
            </p>
          </div>
        ) : null}
        {partReturn && !returned ? (
          <div className="flex items-start gap-2 border-t border-brand-100 bg-brand-50 px-4 py-2.5 text-sm text-brand-800">
            <Undo2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>
              <strong>Some items were returned.</strong> {formatNaira(partReturn.kobo)} came off this receipt. The total is
              now <strong>{formatNaira(partReturn.totalNowKobo)}</strong>.
            </p>
          </div>
        ) : null}
        {viewOnly ? (
          <div className="flex items-start gap-2 border-t border-hairline bg-canvas px-4 py-2.5 text-sm text-ink-600">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>View only. A receipt is printed once, when the sale is made. Ask a manager or admin if it must be printed again.</p>
          </div>
        ) : alreadyPrinted ? (
          <div
            className={`flex items-start gap-2 border-t px-4 py-2.5 text-sm ${
              locked && lockNote ? "border-sell-100 bg-sell-50 text-sell-700" : "border-hairline bg-canvas text-ink-600"
            }`}
          >
            {locked ? <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <Printer className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
            <p>
              {locked
                ? "Printed. A cashier can print each receipt once. Ask a manager or admin if it must be printed again."
                : printedAt
                  ? `Printed before, first at ${new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, timeStyle: "short" }).format(new Date(printedAt))}. You can print it again.`
                  : "Sent to print."}
            </p>
          </div>
        ) : null}
        {/* Once a cashier has printed, the Print button goes away completely. */}
        <div className={`grid gap-2 border-t border-hairline p-4 ${locked ? "grid-cols-2" : "grid-cols-3"}`}>
          {locked ? null : (
          <button
            type="button"
            onClick={doPrint}
            aria-disabled={locked}
            className={`btn ${locked ? "btn-outline cursor-not-allowed text-ink-400" : "btn-dark"}`}
          >
            {locked ? <Lock className="h-4 w-4" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />}
            {locked ? "Printed" : alreadyPrinted ? "Print again" : "Print"}
          </button>
          )}
          <button
            type="button"
            onClick={() => (waOpen ? setWaOpen(false) : openWhatsApp())}
            aria-expanded={waOpen}
            className="btn btn-outline"
          >
            <MessageCircle className="h-4 w-4" aria-hidden />
            WhatsApp
          </button>
          <button type="button" onClick={onClose} className="btn btn-primary">
            {mode === "view" ? <X className="h-4 w-4" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
            {mode === "view" ? "Close" : "New sale"}
          </button>
        </div>
        {mode === "view" && canReturn && !returned && onReturn ? (
          <div className="-mt-1 px-4 pb-3">
            <button
              type="button"
              onClick={() => setReturning(true)}
              className="btn w-full border border-bad-200 bg-white text-bad-700 hover:bg-bad-50"
            >
              <RotateCcw className="h-4 w-4" aria-hidden />
              Return this receipt
            </button>
          </div>
        ) : null}
        <p className="-mt-2 hidden pb-3 text-center text-xs text-ink-400 sm:block">
          {mode === "view" ? "Esc to close" : "Enter for the next customer"}
          {locked ? "" : " · P to print"} · W for WhatsApp
        </p>
      </div>
      {returning && onReturn ? (
        <ReturnDialog
          receiptNo={data.receiptNo}
          totalKobo={data.totalKobo}
          items={data.items.reduce((n, i) => n + i.quantity, 0)}
          onCancel={() => setReturning(false)}
          onConfirm={async (reason) => {
            const error = await onReturn(reason);
            if (!error) setReturning(false);
            return error;
          }}
        />
      ) : null}
    </div>
  );
}

/** 0803..., 803..., +234 803... to 234803...; other international numbers pass through. */
function toWhatsAppNumber(input: string): string | null {
  const d = input.replace(/\D/g, "");
  if (d.startsWith("234")) return d.length === 13 ? d : null;
  if (d.startsWith("0")) return d.length === 11 ? `234${d.slice(1)}` : null;
  if (d.length === 10) return `234${d}`;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** The receipt as a plain WhatsApp message. *Stars* make bold in WhatsApp. */
function receiptText(
  data: ReceiptData,
  org: { name: string; phone: string | null; address?: string | null },
  branch: { name: string },
  settings: { receiptHeader: string | null; receiptFooter: string; receiptShowCashier: boolean },
  design: ReceiptDesign,
  stamp: string,
): string {
  const lines: string[] = [`*${org.name}*`];
  if (settings.receiptHeader) lines.push(settings.receiptHeader);
  if (design.showBranch) lines.push(branch.name);
  lines.push("");
  lines.push(`Receipt ${data.receiptNo ?? "(saved offline)"}`);
  lines.push(stamp);
  if (settings.receiptShowCashier) lines.push(`Served by ${data.cashierName}`);
  lines.push("");
  for (const it of data.items) {
    lines.push(`${it.quantity} x ${it.name}`);
    lines.push(`    ${formatNaira(it.lineTotalKobo)}`);
  }
  lines.push("");
  if (data.discountKobo > 0) {
    lines.push(`Subtotal: ${formatNaira(data.subtotalKobo)}`);
    lines.push(`Discount: -${formatNaira(data.discountKobo)}`);
  }
  if (data.taxKobo > 0) lines.push(`VAT: ${formatNaira(data.taxKobo)}`);
  lines.push(`*Total: ${formatNaira(data.totalKobo)}*`);
  lines.push(`Paid (${PAYMENT_METHOD_LABELS[data.paymentMethod] ?? data.paymentMethod}): ${formatNaira(data.paidKobo)}`);
  if (data.changeKobo > 0) lines.push(`Change: ${formatNaira(data.changeKobo)}`);
  if (data.balanceKobo > 0) lines.push(`*Balance owed: ${formatNaira(data.balanceKobo)}*`);
  if (design.showSavings && data.discountKobo > 0) lines.push(`You saved ${formatNaira(data.discountKobo)} today`);
  lines.push("");
  if (settings.receiptFooter) lines.push(settings.receiptFooter);
  const phones = receiptPhones(design, org.phone);
  if (phones.length) lines.push(`Call us: ${phones.join(", ")}`);
  if (design.extraLine) lines.push(design.extraLine);
  return lines.join("\n");
}

const QUICK_REASONS = ["Printed by mistake", "Customer returned the goods", "Wrong items rung up", "Customer didn't pay"];

/** Ask why, then return the receipt. */
function ReturnDialog({
  receiptNo,
  totalKobo,
  items,
  onCancel,
  onConfirm,
}: {
  receiptNo: string | null;
  totalKobo: number;
  items: number;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<string | null>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = reason.trim().length >= 3;

  async function submit() {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    const message = await onConfirm(reason.trim());
    if (message) {
      setError(message);
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-950/60 p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-label="Return receipt"
        className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="texture-waves bg-bad-700 px-5 py-4 text-white">
          <p className="flex items-center gap-2 text-sm font-semibold text-white/85">
            <RotateCcw className="h-4 w-4" aria-hidden />
            Return receipt {receiptNo ?? ""}
          </p>
          <p className="tabular mt-1 text-2xl font-extrabold">{formatNaira(totalKobo)}</p>
          <p className="text-sm text-white/80">
            {items === 1 ? "1 item goes" : `${items} items go`} back into stock
          </p>
        </div>
        <div className="space-y-3 p-5">
          <p className="text-sm text-ink-700">
            The sale comes off the cashier&apos;s sales and today&apos;s totals. This can&apos;t be undone.
          </p>
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Why is it being returned?</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
                    reason === r ? "bg-navy-800 text-white ring-navy-800" : "bg-white text-ink-700 ring-hairline hover:bg-canvas"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") void submit();
                if (e.key === "Escape") onCancel();
              }}
              placeholder="Or type the reason"
              maxLength={300}
              className="input mt-2"
              autoFocus
            />
          </div>
          {error ? <p className="rounded-lg bg-bad-50 px-3 py-2 text-sm font-medium text-bad-700">{error}</p> : null}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button type="button" onClick={onCancel} className="btn btn-outline">
              Keep the sale
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!ok || busy}
              className="btn bg-bad-700 text-white hover:brightness-110 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" aria-hidden />
              {busy ? "Returning…" : "Return receipt"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
