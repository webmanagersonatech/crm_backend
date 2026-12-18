// In your tuition fee routes file
import express from "express";
import {
  createRazorpayPayment,
  verifyRazorpayPayment,
  razorpayWebhook,
  createInstamojoTuitionPayment,
  instamojoTuitionRedirect,
  instamojoTuitionWebhook,
  createCCAvenueTuitionPayment,
  ccavenueTuitionSuccess,
  ccavenueTuitionCancel,
  manualTuitionPayment,
  getReceiptByPaymentId,
  getAllTransactionReceipts,
} from "./controller";
import {
  getTuitionCollection,
  exportTuitionCollection,
  getTuitionPaymentHistory,
  exportTuitionPaymentHistory,
  getMyTuitionPermissions,
  updateManualTuitionPayment,
  deleteManualTuitionPayment,
  getTuitionFilterOptions,
} from "./admin.controller";
import { requireTuitionPermission } from "./permission";
import { studentProtect } from "../../middlewares/studentAuth";
import { protect } from "../../middlewares/auth";

const router = express.Router();

// Razorpay Routes
router.post("/create/razorpay", studentProtect, createRazorpayPayment);
router.post("/verify/razorpay", verifyRazorpayPayment);
router.post("/webhook/razorpay", razorpayWebhook);
router.post(
  "/manual-payment",
  protect,
  requireTuitionPermission("create"),
  manualTuitionPayment
);
// Instamojo Routes
router.post("/create/instamojo", studentProtect, createInstamojoTuitionPayment);
router.get("/instamojo/redirect", instamojoTuitionRedirect);
router.post("/instamojo/webhook", instamojoTuitionWebhook);

// CCAvenue Routes
router.post("/create/ccavenue", studentProtect, createCCAvenueTuitionPayment);
router.post("/ccavenue/success", ccavenueTuitionSuccess);
router.get("/ccavenue/cancel", ccavenueTuitionCancel);
router.get('/receipt/:paymentId', studentProtect, getReceiptByPaymentId);
// Optional: Get all transactions with filters
router.get("/transactions", studentProtect, getAllTransactionReceipts);
// ============================================================
// ADMIN: Tuition Fee page (Fee Collection + Payment History tabs)
// ============================================================
router.get("/admin/permissions", protect, getMyTuitionPermissions);
router.get(
  "/admin/filters",
  protect,
  requireTuitionPermission("view"),
  getTuitionFilterOptions
);
router.get(
  "/admin/collection/export",
  protect,
  requireTuitionPermission("download"),
  exportTuitionCollection
);
router.get(
  "/admin/collection",
  protect,
  requireTuitionPermission("view"),
  getTuitionCollection
);
router.get(
  "/admin/history/export",
  protect,
  requireTuitionPermission("download"),
  exportTuitionPaymentHistory
);
router.get(
  "/admin/history",
  protect,
  requireTuitionPermission("view"),
  getTuitionPaymentHistory
);
router.put(
  "/admin/payment/:id",
  protect,
  requireTuitionPermission("edit"),
  updateManualTuitionPayment
);
router.delete(
  "/admin/payment/:id",
  protect,
  requireTuitionPermission("delete"),
  deleteManualTuitionPayment
);

export default router;