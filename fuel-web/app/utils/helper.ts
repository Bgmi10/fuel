import { diffDaysUTC, nowUTC } from "./date";

export const formatDate = (date: any) => {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(date));
};

export const generateReferralCode = (name: string) => {
  const prefix = name
    .replace(/[^a-zA-Z]/g, "")
    .toUpperCase()
    .slice(0, 6);

  const random = Math.random().toString(36).substring(2, 6).toUpperCase();

  return `${prefix}${random}`;
};

export function formatPaidAt(date?: Date | string): string {
  if (!date) return "-";
  const d = new Date(date);

  return d.toLocaleString("en-IN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export type GSTBreakdown = {
  baseFee: number;
  cgst: number;
  sgst: number;
  totalTax: number;
  amount: number;
  cgstPercentage: number;
  sgstPercentage: number;
};

export type GSTBreakdownFormatted = {
  baseFee: string;
  cgst: string;
  sgst: string;
  totalTax: string;
  amount: string;
};

/** Adds GST on top of a base amount (in paise). Missing GST counts as 0. */
export const computeGST = (
  amount: number,
  cgstPercentage?: number | null,
  sgstPercentage?: number | null
): GSTBreakdown => {
  const cgstRate = cgstPercentage ?? 0;
  const sgstRate = sgstPercentage ?? 0;

  const cgst = Math.round(amount * (cgstRate / 100));
  const sgst = Math.round(amount * (sgstRate / 100));
  const totalTax = cgst + sgst;

  return {
    baseFee: amount,
    cgst,
    sgst,
    totalTax,
    amount: amount + totalTax,
    cgstPercentage: cgstRate,
    sgstPercentage: sgstRate,
  };
};

/** Convert paise (Razorpay format) to rupees. */
export const paiseToRupees = (paise: number): any => (paise / 100).toFixed(2);

/** Map Razorpay payment method codes to user-friendly labels. */
export const formatPaymentMethod = (method: string): string => {
  const map: Record<string, string> = {
    card: "Card",
    netbanking: "Net Banking",
    upi: "UPI",
    wallet: "Wallet",
    emi: "EMI",
  };
  return map[method] || method;
};

export const isFrozen = (freezeStart?: Date | null, freezeEnd?: Date | null) => {
  if (!freezeStart || !freezeEnd) return false;

  const now = nowUTC();
  return now >= freezeStart && now < freezeEnd;
};

export const isExpired = (endDate: Date) => {
  return nowUTC() > endDate;
};

export const getFreezeDays = (start: Date, end: Date) => {
  return diffDaysUTC(start, end);
};

/** BMI from weight (kg) and height (cm), rounded to 1 decimal place. */
export function calculateBMI(weightKg: number, heightCm: number): number {
  const heightInMeters = heightCm / 100;
  return +(weightKg / (heightInMeters * heightInMeters)).toFixed(1);
}

/** Compare current and previous values. */
export function calculateDifference(current: number, previous: number) {
  const change = +(current - previous).toFixed(1);

  return {
    value: change,
    label: change < 0 ? "decrease" : change > 0 ? "increase" : "no change",
    isPositive: change > 0,
    isNegative: change < 0,
  };
}

export const formatCurrency = (amount: number) => {
  return (amount / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
  });
};