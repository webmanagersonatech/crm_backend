import express from "express";
import { studentProtect } from "../../middlewares/studentAuth";
import { protect } from "../../middlewares/auth";
import { upload } from "../applications/multerConfig";
import {
    createStudent,
    getStudent,
    listStudents,
    updateStudent,
    studentLogin,
    changePasswordwithotpverfiedstudent,
    changePassword,
    getLoggedInStudent,
    deleteStudent,
    exportStudents,
    updateStudentCleanupData,
    uploadStudentImageByAdmin,
    getpaymentrelateddata,
    getReceiptData,
    studentLogout,
    generateUsernamesForInstitute,
    getoverallReferralsByInstitute,
    reshareCredentials,
    getNewAndAdmittedStudents,
    adminChangeStudentPassword,
    updateStudentRegistration,
    getAdvancePaymentRelatedData,
    getStudentWithToken,
    getAdvanceReceiptData,
    bulkChangeStudentProgram,
    bulkPromoteStudentYear,
} from "./controller";

const router = express.Router();
router.post("/", createStudent);
router.post("/changePassword", studentProtect, changePassword);
router.post(
    '/admin/upload-image/:studentId',
    protect,
    upload.any(),
    uploadStudentImageByAdmin
);
router.post("/login", studentLogin);
router.post("/logout", studentLogout);
// In your backend router
router.get("/new-and-admitted", protect, getNewAndAdmittedStudents);
router.put(
    "/admin/change-password/:id",
    protect,
    adminChangeStudentPassword
);
router.put("/admin/registration/:id", protect, updateStudentRegistration);
router.post("/bulk-program-change", protect, bulkChangeStudentProgram);
router.post("/bulk-year-promote", protect, bulkPromoteStudentYear);
router.get("/payment-data", studentProtect, getpaymentrelateddata);
router.get("/receipt-data", studentProtect, getReceiptData);
router.get(
    "/advance-payment-data",
    studentProtect,
    getAdvancePaymentRelatedData
);
router.get(
    "/advance-receipt-data",
    studentProtect,
    getAdvanceReceiptData
);
router.get("/receipt-data", studentProtect, getReceiptData);
router.get('/export', protect, exportStudents);
router.post("/changenewpassword", changePasswordwithotpverfiedstudent);
router.get("/", protect, listStudents);
router.get(
    '/overall-referrals/:id',
    protect,
    getoverallReferralsByInstitute
);
router.post(
    '/reshare-credentials/:studentId',
    protect,
    reshareCredentials
);
router.get("/me", studentProtect, getStudentWithToken);
router.get("/:id", getStudent);
router.get("/student/me", studentProtect, getLoggedInStudent);
router.post(
    "/generate-usernames/:instituteId",
    generateUsernamesForInstitute
);

router.get("/studentindiual/:id", studentProtect, getStudent);
router.put("/:id", protect, updateStudentCleanupData);
router.put("/studentindiual/:id", studentProtect, updateStudent);
router.delete("/:id", protect, deleteStudent);


export default router;
