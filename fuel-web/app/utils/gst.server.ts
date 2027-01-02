import { prisma } from "@/prisma";
import {
  computeGST,
  type GSTBreakdown,
  type GSTBreakdownFormatted,
} from "./helper";

export const calculateGSTBreakdown = async (
  amount: number
): Promise<GSTBreakdown> => {
  const setting = await prisma.setting.findFirst();

  return computeGST(amount, setting?.cgstPercentage, setting?.sgstPercentage);
};

export const calculateGSTBreakdownFormatted = async (
  totalAmount: number
): Promise<GSTBreakdownFormatted> => {
  const breakdown = await calculateGSTBreakdown(totalAmount);

  return {
    baseFee: breakdown.baseFee.toFixed(2),
    cgst: breakdown.cgst.toFixed(2),
    sgst: breakdown.sgst.toFixed(2),
    totalTax: breakdown.totalTax.toFixed(2),
    amount: breakdown.amount.toFixed(2),
  };
};