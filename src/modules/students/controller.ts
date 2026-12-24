import { Request, Response } from "express";
import Student from "./model";
import { studentSchema, registrationUpdateSchema } from "./student.sanitize";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Joi from 'joi';
import { StudentAuthRequest } from "../../middlewares/studentAuth";
import CryptoJS from "crypto-js";
import Settings from "../settings/model";
import FormManage from "../form-manage/model";
import { AuthRequest } from "../auth";
import Application from "../applications/model";
import Payments from "../payment/model";
import Institution from "../institutions/model";
import path from 'path';
import fs from 'fs';
import Permission from '../permissions/model'
import crypto from "crypto";
import Otp from "../otp/model";
import FeeConfiguration from "../fee-configuartion/model"
import FeeConcession from "../fees-concession/model"
import AdvanceToken from "../advance-tokenamount/model"

// Bulk program change is allowed for this institute only
const BULK_PROGRAM_CHANGE_INSTITUTE_ID = "INS-3-ZXYXKM";


const SibApiV3Sdk = require("sib-api-v3-sdk");

const defaultClient = SibApiV3Sdk.ApiClient.instance;
defaultClient.authentications["api-key"].apiKey = process.env.BREVO_API_KEY;
const emailApi = new SibApiV3Sdk.TransactionalEmailsApi();
const SECRET_KEY = "sonacassecretkey@2025";



const ADVANCE_TOKEN_ACADEMIC_YEAR = "2027-2028";
const DEFAULT_ADVANCE_TOKEN_FEE = 20000;

const ADVANCE_TOKEN_AMOUNT_BY_PROGRAM: Record<string, number> = {
  // Pre-school
  PREKG00001: 20000,
  LKG0000002: 20000,
  UKG0000003: 20000,

  // Std I – V
  STD0000001: 20000,
  STD0000002: 20000,
  STD0000003: 20000,
  STD0000004: 20000,
  STD0000005: 20000,

  // Std VI – IX
  STD0000006: 20000,
  STD0000007: 20000,
  STD0000008: 20000,
  STD0000009: 20000,
};

const resolveAdvanceTokenFee = (programId: string | undefined): number => {
  if (programId && ADVANCE_TOKEN_AMOUNT_BY_PROGRAM[programId] != null) {
    return ADVANCE_TOKEN_AMOUNT_BY_PROGRAM[programId];
  }
  return DEFAULT_ADVANCE_TOKEN_FEE;
};

// Study year filter (1st, 2nd ...). Students without a year are 1st year.
const studyYearFilter = (year: unknown) => {
  const years: (string | null)[] = ([] as unknown[]).concat(year).map(String);
  // null also matches documents that have no year field
  if (years.includes("1")) years.push("", null);
  return { $in: years };
};

// Generate random password
const generatePassword = (length = 8) => {
  return Math.random().toString(36).slice(-length);
};

const cleanText = (text: string) => {
  return text.replace(/[^a-zA-Z ]/g, "");
};

// get first letter of each word (INSTITUTE)
const getInstituteShort = (name: string) => {
  return cleanText(name)
    .split(" ")
    .map(word => word[0])
    .join("")
    .slice(0, 4) // limit to 4 chars
    .toUpperCase();
};

const generateUsername = (
  instituteName: string,
  firstName: string
) => {
  const inst = getInstituteShort(instituteName); // e.g. SMCO
  const name = cleanText(firstName).slice(0, 4).toUpperCase(); // e.g. VINO

  const random = crypto.randomBytes(2).toString("hex").toUpperCase(); // e.g. A3F9

  return `${inst}${name}${random}`.slice(0, 12); // EXACT 12 chars
};

// Send password email
const sendPasswordEmail = async (
  email: string,
  firstname: string,
  username: string,
  password: string,
  instituteName: string,
  supportEmail: string,
  phone: string,
  instituteId: string
) => {
  const emailData = {
    sender: { email: "no-reply@sonatech.ac.in", name: "Hika" },
    to: [{ email, name: firstname || "Student" }],
    subject: "Your Account Password",
    htmlContent: `
    <div style="font-family: Arial, sans-serif; padding:20px; line-height:1.6">
      
      <p>Greetings from <b>${instituteName}</b>.</p>

      <p>Thank you for completing the registration for the <b>Online Application – Admission</b>.</p>

      <p>Your login credentials are given below:</p>

      <p>
    <b>Username:</b> ${username}<br/>
    <b>Password:</b> ${password}
      </p>

      <p>You may log in using the following link:</p>

      <p>
      <a href="https://hikaapp.sonastar.com/${instituteId}" 
      style="background:#2563eb;color:white;padding:10px 16px;text-decoration:none;border-radius:6px">
      Application Login
      </a>
      </p>

      <p>For security reasons, we strongly recommend that you change your password after your first login.</p>

      <p>Please keep your login credentials confidential and do not share them with anyone.</p>

      <p>If you face any issues while logging in or completing your application, feel free to contact our Admission Office:</p>

      <p>
      📞 Phone: ${phone}<br/>
      📧 Email: ${supportEmail}
      </p>

      <br/>

      <p>We wish you all the best in completing your application and look forward to welcoming you to our institution.</p>

      <p>
      Warm regards,<br/>
      <b>${instituteName}</b>
      </p>

    </div>
    `,
  };

  await emailApi.sendTransacEmail(emailData);
};


export const getAdvancePaymentRelatedData = async (
  req: StudentAuthRequest,
  res: Response
) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    // 1. Find student
    const student = await Student.findById(studentId).select(
      "_id firstname lastname studentId email mobileNo applicationId instituteId programId academicYear"
    );


    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // 2. Validate student's academic year
    const studentAcademicYear = String(
      student.academicYear ?? ""
    ).trim();

    if (studentAcademicYear !== ADVANCE_TOKEN_ACADEMIC_YEAR) {
      return res.status(403).json({
        success: false,
        message: `Advance payment is only available for academic year ${ADVANCE_TOKEN_ACADEMIC_YEAR}`,
      });
    }

    // 3. Find application
    const application = await Application.findOne({
      applicationId: student.applicationId,
      instituteId: student.instituteId,
    }).select("formStatus paymentStatus academicYear programId");

    if (!application) {
      return res.status(404).json({
        success: false,
        message: "Application not found",
      });
    }

    // 4. Validate application form
    if (application.formStatus !== "Complete") {
      return res.status(400).json({
        success: false,
        message:
          "Please complete your application before proceeding to advance payment.",
      });
    }

    // 5. Validate application fee payment
    if (application.paymentStatus !== "Paid") {
      return res.status(400).json({
        success: false,
        message:
          "Please pay your application fee before proceeding to advance payment.",
      });
    }

    // 6. Fetch institute settings and courses
    const settingsDoc = await Settings.findOne({
      instituteId: student.instituteId,
    }).select("gstPercentage paymentMethod academicYear courses");

    // 7. Resolve academic year
    const academicYear =
      student.academicYear ||
      application.academicYear ||
      settingsDoc?.academicYear ||
      "";

    // 8. Resolve program ID
    const programId =
      student.programId ||
      application.programId ||
      undefined;

    // 9. Match program ID with configured course ID
    const matchedCourse = settingsDoc?.courses?.find(
      (course: any) =>
        String(course.courseId).trim() ===
        String(programId ?? "").trim()
    );

    const programName = matchedCourse?.name ?? "";

    // 10. Calculate advance token fee
    const advanceTokenFee = resolveAdvanceTokenFee(programId);

    const gstPercentage = Number(
      settingsDoc?.gstPercentage ?? 0
    );

    const gstAmount =
      (advanceTokenFee * gstPercentage) / 100;

    const totalAmount = advanceTokenFee + gstAmount;


    const existingAdvancePayment = await AdvanceToken.findOne({
      studentId: student.studentId,
      instituteId: student.instituteId,
      applicationId: student.applicationId,
      academicYear: student.academicYear,
      status: "paid",
    }).lean();

    const isPaid = Boolean(existingAdvancePayment);

    // 11. Return payment data
    return res.status(200).json({
      success: true,
      data: {
        name: `${student.firstname ?? ""} ${student.lastname ?? ""
          }`.trim(),

        email: student.email,
        mobileNo: student.mobileNo,
        applicationId: student.applicationId,

        programId,
        programName,
        courseId: programId,

        amount: advanceTokenFee,
        gstAmount,
        advanceTokenFee: totalAmount,
        isPaid,
        academicYear,
        paymentMethod: settingsDoc?.paymentMethod,
        gstPercentage,
      },
    });
  } catch (err) {
    console.error(
      "getAdvancePaymentRelatedData error:",
      err
    );

    return res.status(500).json({
      success: false,
      message: "Failed to fetch advance payment details",
    });
  }
};
/* ============================================================
   GET ADVANCE TOKEN RECEIPT DATA
============================================================ */
export const getAdvanceReceiptData = async (
  req: StudentAuthRequest,
  res: Response
) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    /* 1. Find student */
    const student = await Student.findById(studentId).select(
      "_id firstname lastname studentId email mobileNo applicationId instituteId programId academicYear"
    );

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    /* 2. Find the paid advance token for this student + AY */
    const advancePayment = await AdvanceToken.findOne({
      studentId: student.studentId,
      instituteId: student.instituteId,
      applicationId: student.applicationId,
      academicYear: student.academicYear,
      status: "paid",
    })
      .sort({ createdAt: -1 })
      .lean();

    if (!advancePayment) {
      return res.status(404).json({
        success: false,
        errorCode: "ADVANCE_PAYMENT_NOT_FOUND",
        message: "No paid advance token found for this student",
      });
    }

    /* 3. Resolve institute info + settings (logo, courses, gst) */
    const settingsDoc = await Settings.findOne({
      instituteId: student.instituteId,
    })
      .select(
        "gstPercentage paymentMethod courses logo instituteName name"
      )
      .lean();

    const ap: any = advancePayment;

    const programId =
      ap.programId ?? student.programId ?? "";

    const matchedCourse = settingsDoc?.courses?.find(
      (course: any) =>
        String(course.courseId).trim() === String(programId).trim()
    );

    const programName = matchedCourse?.name ?? "";

    /* 4. Institute name (with fallback to Institution doc) */
    let instituteName =
      (settingsDoc as any)?.instituteName ??
      (settingsDoc as any)?.name ??
      "";

    if (!instituteName) {
      const instDoc = await Institution.findOne({
        instituteId: student.instituteId,
      })
        .select("name instituteName")
        .lean();

      instituteName =
        (instDoc as any)?.name ??
        (instDoc as any)?.instituteName ??
        "";
    }

    /* 5. Institute logo */
    const instituteLogo =
      (settingsDoc as any)?.logo ?? "";

    /* 6. Amounts */
    const gstPercentage = Number(settingsDoc?.gstPercentage ?? 0);

    const amount = Number(ap.amount ?? 0);
    const gstAmount = Number(ap.gstAmount ?? 0);
    const totalAmount = Number(ap.totalAmount ?? amount + gstAmount);

    /* 7. Compose receipt */
    return res.status(200).json({
      success: true,
      data: {
        /* Student */
        name: `${student.firstname ?? ""} ${student.lastname ?? ""}`.trim(),
        email: student.email,
        mobileNo: student.mobileNo,

        /* Institute */
        instituteName,
        instituteLogo,

        /* Application / program */
        applicationId: student.applicationId,
        programId,
        programName,
        academicYear: ap.academicYear ?? student.academicYear,

        /* Amounts */
        amount,
        gstAmount,
        totalAmount,
        gstPercentage,

        /* Payment */
        paymentId: ap.paymentId ?? null,
        orderId: ap.orderId ?? null,
        transactionId: ap.paymentId ?? ap.orderId ?? null,
        gateway: ap.gateway ?? null,
        paymentMethod:
          settingsDoc?.paymentMethod ?? ap.gateway ?? null,
        paymentStatus: "Paid",

        /* Timing */
        paymentDate: ap.updatedAt ?? ap.createdAt ?? null,

        /* Convenience */
        isAdvanceToken: true,
      },
    });
  } catch (err) {
    console.error("getAdvanceReceiptData error:", err);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch advance receipt data",
    });
  }
};

// Create a new student
// In your student controller (createStudent function)
export const createStudent = async (req: Request, res: Response) => {
  try {
    const { error, value } = studentSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.details[0].message
      });
    }

    const { email, firstname, mobileNo, instituteId, captchaInput } = value;

    // 🔐 CAPTCHA VALIDATION
    if (!captchaInput) {
      return res.status(400).json({ success: false, message: "Captcha is required" });
    }

    if (!req.session.captcha) {
      return res.status(400).json({ success: false, message: "Captcha expired. Please refresh." });
    }

    if (captchaInput.toLowerCase() !== req.session.captcha.toLowerCase()) {
      req.session.captcha = null;
      return res.status(400).json({ success: false, message: "Invalid captcha. Please try again." });
    }

    req.session.captcha = null;

    // 🔍 CHECK EXISTING EMAIL & MOBILE
    const existing = await Student.findOne({ instituteId, email });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: "Student with this email already exists in this institute"
      });
    }

    const existingMobile = await Student.findOne({ instituteId, mobileNo });
    if (existingMobile) {
      return res.status(400).json({
        success: false,
        message: "Mobile number already exists in this institute"
      });
    }

    // 🏫 GET INSTITUTION
    const institution = await Institution.findOne({ instituteId });
    if (!institution) {
      return res.status(404).json({
        success: false,
        message: "Institution not found"
      });
    }


    

    // 🔐 GENERATE PASSWORD
    const plainPassword = generatePassword();


    let username = "";
    let exists = true;

    // 🔁 LOOP UNTIL UNIQUE USERNAME

    while (exists) {
      username = generateUsername(institution.name, firstname);

      const userCheck = await Student.findOne({ username });
      exists = !!userCheck;
    }

    // 🚀 CREATE STUDENT (WITH RETRY SAFETY)
    let student;
    try {
      student = await Student.create({
        ...value,
        username,
        password: plainPassword
      });
    } catch (err: any) {
      // 💥 HANDLE DUPLICATE (RACE CONDITION)
      if (err.code === 11000) {
        return res.status(400).json({
          success: false,
          message: "Username already exists. Please try again."
        });
      }
      throw err;
    }

    // 📧 SEND EMAIL
    try {
      await sendPasswordEmail(
        email,
        firstname,
        username,
        plainPassword,
        institution.name,
        institution.email || "",
        institution.phoneNo || "",
        instituteId
      );
    } catch (err: any) {
      console.error("Email failed:", err.message);
    }

    // ✅ SUCCESS RESPONSE
    return res.status(201).json({
      success: true,
      message: "Registration successful! Username and Password sent to email.",
      data: {
        id: student._id,
        email: student.email,
        name: `${student.firstname} ${student.lastname}`
      }
    });

  } catch (err) {
    console.error("Error creating student:", err);

    return res.status(500).json({
      success: false,
      message: "Internal server error. Please try again later."
    });
  }
};

export const generateUsernamesForInstitute = async (req: Request, res: Response) => {
  try {
    const { instituteId } = req.params;

    if (!instituteId) {
      return res.status(400).json({ message: "InstituteId is required" });
    }

    // 🏫 Get institute
    const institution = await Institution.findOne({ instituteId });
    if (!institution) {
      return res.status(404).json({ message: "Institution not found" });
    }

    // 👇 Find students WITHOUT username
    const students = await Student.find({
      instituteId,
      $or: [
        { username: { $exists: false } },
        { username: "" }
      ]
    }).limit(5);

    let updatedCount = 0;

    for (const student of students) {
      let username = "";
      let exists = true;

      // 🔁 Ensure unique username
      while (exists) {
        username = generateUsername(institution.name, student.firstname);
        const userCheck = await Student.findOne({ username });
        exists = !!userCheck;
      }

      // 🔐 Generate password
      const plainPassword = generatePassword();

      // ✅ Using genSalt + hash (your method)
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(plainPassword, salt);

      // 🚀 Update (NO save)
      await Student.findByIdAndUpdate(
        student._id,
        {
          $set: {
            username,
            password: hashedPassword
          }
        },
        { new: true }
      );

      // 📧 Send email
      try {
        await sendPasswordEmail(
          student.email,
          student.firstname,
          username,
          plainPassword,
          institution.name,
          institution.email || "",
          institution.phoneNo || "",
          instituteId
        );
      } catch (err: any) {
        console.error(`Email failed for ${student.email}`, err.message);
      }

      updatedCount++;
    }

    return res.json({
      success: true,
      message: `${updatedCount} students updated and emails sent`
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const studentLogin = async (req: Request, res: Response) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ message: "username and password are required" });

    const student = await Student.findOne({ username });
    if (!student) return res.status(404).json({ message: "Student not found" });
    if (student.status !== "active") return res.status(403).json({ message: "Student is inactive" });

    const isMatch = await bcrypt.compare(password, student.password);
    if (!isMatch) return res.status(401).json({ message: "Invalid password" });

    const token = jwt.sign(
      { id: student._id, studentId: student.studentId, instituteId: student.instituteId, username: student.username, },
      process.env.JWT_SECRET || "secret",
      { expiresIn: "7d" }
    );
    const isProduction = process.env.NODE_ENV === "production";

    res.cookie("token", token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: "/",
    });


    // 🍪 Set INSTITUTE cookie
    res.cookie("instituteId", student.instituteId, {
      httpOnly: false,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      domain: ".sonastar.com",
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: "/",
    });
    res.status(200).json({
      success: true,
      message: "Login successful",
      data: {
        studentId: student.studentId,
        firstname: student.firstname,
        lastname: student.lastname,
        username: student.username,
      },
    });
  } catch (err) {
    console.error("Student login error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const studentLogout = async (req: Request, res: Response) => {
  try {
    res.cookie("token", "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      expires: new Date(0),
      path: "/",
    });

    return res.status(200).json({
      success: true,
      message: "Logout successful",
    });
  } catch (err) {
    console.error("Logout error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
};

/*
 * Who may reset a student's password:
 * superadmin, or an admin of the same institute (and department) who has
 * view permission on "Students" or "Students Pass Change".
 * Returns a filter for the student lookup, or null when not allowed.
 */
const passwordAccessFilter = async (user: any, studentId: string) => {
  if (user?.role === "superadmin") return { _id: studentId };
  if (user?.role !== "admin" || !user.instituteId) return null;

  const permissionDoc = await Permission.findOne({
    instituteId: user.instituteId,
    userId: user.id,
  });

  const allowed = permissionDoc?.permissions.some(
    (p: any) =>
      ["Students", "Students Pass Change"].includes(p.moduleName) && p.view
  );
  if (!allowed) return null;

  const filter: any = { _id: studentId, instituteId: user.instituteId };
  if (user.departments && user.departments.length > 0) {
    filter.programId = { $in: [...user.departments, null, ""] };
  }
  return filter;
};

export const reshareCredentials = async (req: AuthRequest, res: Response) => {
  try {
    const { studentId } = req.params;

    if (!studentId) {
      return res.status(400).json({
        success: false,
        message: "Student ID is required"
      });
    }

    const filter = await passwordAccessFilter(req.user, studentId);
    if (!filter) {
      return res.status(403).json({
        success: false,
        message: "You have no permission to reshare student credentials."
      });
    }

    const student = await Student.findOne(filter);
    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found"
      });
    }

    const institution = await Institution.findOne({
      instituteId: student.instituteId
    });
    if (!institution) {
      return res.status(404).json({
        success: false,
        message: "Institution not found"
      });
    }

    const plainPassword = generatePassword();

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(plainPassword, salt);


    await Student.findByIdAndUpdate(
      student._id,
      {
        $set: {
          password: hashedPassword,
        }
      },
      { new: true }
    );

    try {
      await sendPasswordEmail(
        student.email,
        student.firstname,
        student.username, // Keep same username
        plainPassword,
        institution.name,
        institution.email || "",
        institution.phoneNo || "",
        student.instituteId
      );
    } catch (err: any) {
      console.error("Email failed:", err.message);
      return res.status(500).json({
        success: false,
        message: "Password was reset but email sending failed. Please try again."
      });
    }

    // ✅ Success response
    return res.status(200).json({
      success: true,
      message: "Credentials reshared successfully! New password has been sent to the student's email.",
      data: {
        studentId: student.studentId,
        username: student.username,
        email: student.email,
        name: `${student.firstname} ${student.lastname}`.trim()
      }
    });

  } catch (err) {
    console.error("Error resharing credentials:", err);
    return res.status(500).json({
      success: false,
      message: "Internal server error. Please try again later."
    });
  }
};
// Get a single student by ID
export const getStudent = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const student = await Student.findById(id).populate({
      path: "application",
      select: "personalDetails",
    });

    if (!student) return res.status(404).json({ message: "Student not found" });

    const settingsDoc = await Settings.findOne({
      instituteId: student.instituteId
    }).select("courseYears courses");

    // Course-wise total years (optional) -> falls back to the global courseYears
    const matchedCourse: any = (settingsDoc?.courses || []).find(
      (c: any) => c && typeof c === "object" && String(c.courseId ?? "").trim() === String(student.programId ?? "").trim()
    );
    const globalCourseYears = settingsDoc?.courseYears || 0;
    const courseYears = matchedCourse?.totalYears || globalCourseYears;

    res.status(200).json({
      success: true,
      data: student,
      courseYears,        // effective total years for this student's program
      globalCourseYears,  // institute-wide default
    });
  } catch (err) {
    console.error("Error getting student:", err);
    res.status(500).json({ message: "Internal server error" });
  }
};
export const getoverallReferralsByInstitute = async (
  req: Request,
  res: Response
) => {
  try {
    const { id } = req.params;

    const student: any = await Student.findById(id).select(
      "firstname lastname email programId studentId instituteId year academicYear"
    );

    if (!student) {
      return res.status(404).json({
        message: "Student not found"
      });
    }

    // Match the fee configuration for the student's academic year (same as
    // getFeeConfigurationByStudent). Fall back to any config for the institute.
    const configFilter: any = { instituteId: student.instituteId };
    if (student.academicYear) configFilter.academicYear = student.academicYear;

    const feeConfiguration: any =
      (await FeeConfiguration.findOne(configFilter).select(
        "referrals courseFeeStructure academicYear"
      )) ||
      (await FeeConfiguration.findOne({
        instituteId: student.instituteId,
      }).select("referrals courseFeeStructure academicYear"));

    const matchedCourse = feeConfiguration?.courseFeeStructure?.find(
      (course: any) => course.courseId === student.programId
    );

    const feeConcession = await FeeConcession.findOne({
      studentId: student._id,
      instituteId: student.instituteId,
    }).select("reason referralIds counsellorName");

    // Build course fee response
    let courseFeeResponse = null;

    if (matchedCourse) {
      courseFeeResponse = {
        courseId: matchedCourse.courseId,
        courseName: matchedCourse.name,
        years: matchedCourse.years
          .filter(
            (year: any) => Number(year.year) === Number(student.year ?? 1)
          )
          .map((year: any) => {
            // Filter out "Full Payment" and only keep installment options
            const installmentOptions =
              year.paymentOptions?.filter(
                (option: any) => option.type === "installment"
              ) || [];

            // Map to only return name and paymentOptionId
            const paymentOptions = installmentOptions.map((option: any) => ({
              name: option.name,
              value: option.paymentOptionId,
            }));

            return {
              year: year.year,
              totalAmount: year.amount,
              tuitionFee: year.tuitionFee,
              otherFee: year.otherFee,
              feesdescription: year.otherFeeDescription,
              paymentOptions: paymentOptions,
            };
          }),
      };
    }

    res.status(200).json({
      success: true,
      data: student,
      // ✅ Same pattern as getFeeConfigurationByStudent:
      // fee configuration's academic year first, then student's
      academicYear: feeConfiguration?.academicYear || student.academicYear || null,
      courseFee: courseFeeResponse,
      referrals: feeConfiguration?.referrals || [],
      feeConcession: feeConcession || null,
    });
  } catch (err) {
    console.error("Error getting student fee details:", err);

    res.status(500).json({
      message: "Internal server error",
    });
  }
};


// GET /students/new-and-admitted
export const getNewAndAdmittedStudents = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;

    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const search = (req.query.search as string) || "";

    // Only students who signed up but have no application yet
    const query: any = { applicationId: { $in: [null, ""] } };

    // ---- Role-based access ----
    if (user.role !== "superadmin") {
      const permissionDoc = await Permission.findOne({
        instituteId: user.instituteId,
        userId: user.id,
      });

      const passChangePermission = permissionDoc?.permissions.find(
        (p: any) => p.moduleName === "Students Pass Change"
      );

      if (!passChangePermission?.view) {
        return res.status(403).json({
          success: false,
          message: "You have no permission to view this data",
        });
      }
    }

    if (user.role === "superadmin") {
      const instituteId = (req.query.instituteId as string) || "all";
      if (instituteId !== "all") query.instituteId = instituteId;
    } else if (user.role === "admin") {
      query.instituteId = user.instituteId;
      if (user.departments && user.departments.length > 0) {
        // students without an application usually have no program yet
        query.programId = { $in: [...user.departments, null, ""] };
      }
    } else {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view students",
      });
    }

    // ✅ Search: name / email / phone / username
    if (search.trim()) {
      const regex = { $regex: search, $options: "i" };
      query.$or = [
        { firstname: regex },
        { lastname: regex },
        { email: regex },
        { mobileNo: regex },
        { username: regex },
      ];
    }

    const students = await (Student as any).paginate(query, {
      page,
      limit,
      select: "firstname lastname email mobileNo username country state city instituteId",
      sort: { createdAt: -1 },
    });

    return res.status(200).json({
      success: true,
      data: students,
    });
  } catch (err: any) {
    console.error("getNewAndAdmittedStudents error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error",
    });
  }
};

/* ============================================================
   Admin change student password
   - validates strong password
   - admin must have "Students" permission (unless superadmin)
   - cannot change password of a student in another institute
============================================================ */
/* Edit registration details of a student who has no application yet */
export const updateStudentRegistration = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const user = req.user;
    const { id } = req.params;

    if (user.role !== "superadmin" && user.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to edit students",
      });
    }

    if (user.role !== "superadmin") {
      const permissionDoc = await Permission.findOne({
        instituteId: user.instituteId,
        userId: user.id,
      });

      const permission = permissionDoc?.permissions.find(
        (p: any) => p.moduleName === "Students Pass Change"
      );

      if (!permission?.edit) {
        return res.status(403).json({
          success: false,
          message: "You have no permission to edit student details",
        });
      }
    }

    const { error, value } = registrationUpdateSchema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: error.details[0].message,
      });
    }

    // Admins can only edit students of their own institute / departments
    const filter: any = { _id: id, applicationId: { $in: [null, ""] } };
    if (user.role === "admin") {
      filter.instituteId = user.instituteId;
      if (user.departments && user.departments.length > 0) {
        filter.programId = { $in: [...user.departments, null, ""] };
      }
    }

    const student = await Student.findOne(filter).select(
      "instituteId email mobileNo"
    );

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found or already has an application",
      });
    }

    const others = {
      instituteId: student.instituteId,
      _id: { $ne: student._id },
    };

    if (value.email !== String(student.email ?? "").toLowerCase()) {
      const escaped = value.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const emailTaken = await Student.exists({
        ...others,
        email: { $regex: `^${escaped}$`, $options: "i" },
      });
      if (emailTaken) {
        return res.status(400).json({
          success: false,
          message: "Student with this email already exists in this institute",
        });
      }
    }

    if (value.mobileNo !== student.mobileNo) {
      const mobileTaken = await Student.exists({
        ...others,
        mobileNo: value.mobileNo,
      });
      if (mobileTaken) {
        return res.status(400).json({
          success: false,
          message: "Mobile number already exists in this institute",
        });
      }
    }

    await Student.updateOne({ _id: student._id }, { $set: value });

    return res.status(200).json({
      success: true,
      message: "Student details updated successfully.",
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(400).json({
        success: false,
        message: "Another student already uses these details",
      });
    }
    console.error("updateStudentRegistration error:", err);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

export const adminChangeStudentPassword = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const admin = req.user;
    const { id } = req.params;
    const { password } = req.body;

    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Student ID is required",
      });
    }

    // ---------- 1) Validate new password (strong) ----------
    if (!password || typeof password !== "string") {
      return res.status(400).json({
        success: false,
        message: "Password is required",
      });
    }

    const pwd = password.trim();

    if (pwd.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 8 characters.",
      });
    }
    if (/\s/.test(pwd)) {
      return res.status(400).json({
        success: false,
        message: "Password must not contain spaces.",
      });
    }
    if (!/[A-Z]/.test(pwd)) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 1 uppercase letter.",
      });
    }
    if (!/[a-z]/.test(pwd)) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 1 lowercase letter.",
      });
    }
    if (!/[0-9]/.test(pwd)) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 1 number.",
      });
    }
    if (!/[^A-Za-z0-9]/.test(pwd)) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 1 special character.",
      });
    }

    // ---------- 2) Permission check ----------
    const filter = await passwordAccessFilter(admin, id);
    if (!filter) {
      return res.status(403).json({
        success: false,
        message: "You have no permission to change student password.",
      });
    }

    // ---------- 3) Find student ----------
    const student = await Student.findOne(filter).select(
      "_id instituteId programId firstname lastname username"
    );

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // ---------- 5) Hash & update ----------
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(pwd, salt);

    await Student.findByIdAndUpdate(
      student._id,
      { $set: { password: hashedPassword } },
      { new: true }
    );

    return res.status(200).json({
      success: true,
      message: "Password changed successfully.",
      data: {
        studentId: student._id,
        username: student.username,
        name: `${student.firstname} ${student.lastname}`.trim(),
      },
    });
  } catch (err: any) {
    console.error("adminChangeStudentPassword error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Internal server error",
    });
  }
};


// Get all students
export const listStudents = async (req: AuthRequest, res: Response) => {
  try {
    // Pagination
    const user = req.user
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const startCutoff = req.query.startCutoff as string;
    const endCutoff = req.query.endCutoff as string;
    // Search
    const search = (req.query.search as string) || "";

    // Status filter
    const status = (req.query.status as string) || "all";

    // Filters from frontend
    const bloodGroup = (req.query.bloodGroup as string) || "all";
    const bloodDonate = (req.query.bloodDonate as string) || "all"; // "true" | "false" | "all"
    const hostelWilling = (req.query.hostelWilling as string) || "all"; // "yes" | "no" | "all"
    const quota = (req.query.quota as string) || "all";
    const feedbackRating = (req.query.feedbackRating as string) || "all";
    const familyOccupation = (req.query.familyOccupation as string) || "all";
    const academicYear = (req.query.academicYear as string) || "all";
    const year = req.query.year;
    const community = req.query.community || "all";

    // Location filters
    const country = (req.query.country as string) || "all";
    const state = (req.query.state as string) || "all";
    const city = req.query.city || "all";

    // Role-based access
    const userRole = req.user.role;
    const query: any = {};

    if (user.role !== "superadmin") {

      const permissionDoc = await Permission.findOne({
        instituteId: user.instituteId,
        userId: user.id,
      });

      const summerCampPermission = permissionDoc?.permissions.find(
        (p: any) => p.moduleName === "Students"
      );

      if (!summerCampPermission?.view) {
        return res.status(403).json({
          message: "You have no permission to view this data",
        });
      }
    }

    if (userRole === "superadmin") {
      const instituteId = (req.query.instituteId as string) || "all";
      if (instituteId !== "all") query.instituteId = instituteId;
    } else if (userRole === "admin") {
      query.instituteId = req.user.instituteId;
      if (req.user.departments && req.user.departments.length > 0) {
        query.programId = { $in: req.user.departments };
      }
    } else {
      return res.status(403).json({
        status: false,
        message: "You are not authorized to view students",
      });
    }

    // Text search
    if (search.trim()) {
      query.$or = [
        { firstname: { $regex: search, $options: "i" } },
        { lastname: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { studentId: { $regex: search, $options: "i" } },
        { admissionUniversityRegNo: { $regex: search, $options: "i" } },

        { state: { $regex: search, $options: "i" } },
        { city: { $regex: search, $options: "i" } },
      ];
    }

    // Status filter
    if (status !== "all") query.status = status;

    // Corrected Filters (matching your MongoDB schema)
    if (bloodGroup !== "all") query.bloodGroup = bloodGroup;
    if (bloodDonate !== "all") query.bloodWilling = bloodDonate === "true";
    if (hostelWilling !== "all") query.hostelWilling = hostelWilling === "yes";
    if (quota !== "all") query.admissionQuota = quota;
    if (feedbackRating !== "all") query.feedbackRating = feedbackRating;
    if (familyOccupation !== "all") query.familyOccupation = familyOccupation;
    if (academicYear !== "all") query.academicYear = academicYear;
    if (year) query.year = studyYearFilter(year);

    if (community && community !== "all") {
      if (Array.isArray(community)) {
        query.community = { $in: community };
      } else {
        query.community = community;
      }
    }

    if (req.query.program) {
      if (Array.isArray(req.query.program)) {
        query.programId = { $in: req.query.program };
      } else {
        query.programId = req.query.program;
      }
    }
    // ✅ Safe Cutoff Filter
    if (startCutoff || endCutoff) {
      const min = startCutoff ? Number(startCutoff) : null;
      const max = endCutoff ? Number(endCutoff) : null;

      query.overallCutoff = {};

      if (min !== null && !isNaN(min)) {
        query.overallCutoff.$gte = min;
      }

      if (max !== null && !isNaN(max)) {
        query.overallCutoff.$lte = max;
      }
    }
    // Location filters
    if (country !== "all") query.country = country;
    if (state !== "all") query.state = state;

    if (city !== "all") {
      if (Array.isArray(city)) {
        query.city = { $in: city };
      } else {
        query.city = city;
      }
    }

    query.interactions = "Admitted";
    // Pagination + populate
    const students = await (Student as any).paginate(query, {
      page,
      limit,
      select: "-password",
      sort: { createdAt: -1 },
      populate: [
        { path: "application", select: "_id" }, // only _id from application
        { path: "institute", select: "name" }  // only name from institute
      ],
    });
    const Filter: any = {}

    if (query.instituteId) {
      Filter.instituteId = query.instituteId
    }

    const academicYears = await Student.distinct("academicYear", Filter)
    const settings = await Settings.findOne({ instituteId: query.instituteId });

    let courses = settings?.courses || [];

    if (user.departments && user.departments.length > 0) {
      courses = courses.filter((course: any) =>
        user.departments.includes(course.courseId)
      );
    }
    return res.status(200).json({ status: true, students, academicYears, courses: courses || [], });
  } catch (err: any) {
    console.error("List Students Error:", err);
    return res.status(500).json({
      status: false,
      message: err.message || "Server error",
    });
  }
};
export const exportStudents = async (req: AuthRequest, res: Response) => {
  try {
    // Search
    const search = (req.query.search as string) || "";
    const startCutoff = req.query.startCutoff as string;
    const endCutoff = req.query.endCutoff as string;
    // Status filter
    const status = (req.query.status as string) || "all";

    // Filters from frontend
    const bloodGroup = (req.query.bloodGroup as string) || "all";
    const bloodDonate = (req.query.bloodDonate as string) || "all";
    const hostelWilling = (req.query.hostelWilling as string) || "all";
    const quota = (req.query.quota as string) || "all";
    const feedbackRating = (req.query.feedbackRating as string) || "all";
    const familyOccupation = (req.query.familyOccupation as string) || "all";
    const academicYear = (req.query.academicYear as string) || "all";
    const year = req.query.year;

    // Location filters
    const country = (req.query.country as string) || "all";
    const state = (req.query.state as string) || "all";
    const city = req.query.city || "all";
    const community = req.query.community || "all";
    // Role-based access
    const userRole = req.user.role;
    const query: any = {};

    if (userRole === "superadmin") {
      const instituteId = (req.query.instituteId as string) || "all";
      if (instituteId !== "all") query.instituteId = instituteId;
    } else if (userRole === "admin") {
      query.instituteId = req.user.instituteId;
      if (req.user.departments && req.user.departments.length > 0) {
        query.programId = { $in: req.user.departments };
      }
    } else {
      return res.status(403).json({
        status: false,
        message: "You are not authorized to view students",
      });
    }

    // Text search
    if (search.trim()) {
      query.$or = [
        { firstname: { $regex: search, $options: "i" } },
        { lastname: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { studentId: { $regex: search, $options: "i" } },
        { admissionUniversityRegNo: { $regex: search, $options: "i" } },

        { state: { $regex: search, $options: "i" } },
        { city: { $regex: search, $options: "i" } },
      ];
    }

    // Status filter
    if (status !== "all") query.status = status;

    // Corrected Filters
    if (bloodGroup !== "all") query.bloodGroup = bloodGroup;
    if (bloodDonate !== "all") query.bloodWilling = bloodDonate === "true";
    if (hostelWilling !== "all") query.hostelWilling = hostelWilling === "yes";
    if (quota !== "all") query.admissionQuota = quota;
    if (feedbackRating !== "all") query.feedbackRating = feedbackRating;
    if (familyOccupation !== "all") query.familyOccupation = familyOccupation;
    if (academicYear !== "all") query.academicYear = academicYear;
    if (year) query.year = studyYearFilter(year);

    if (community && community !== "all") {
      if (Array.isArray(community)) {
        query.community = { $in: community };
      } else {
        query.community = community;
      }
    }
    if (req.query.program) {
      if (Array.isArray(req.query.program)) {
        query.programId = { $in: req.query.program };
      } else {
        query.programId = req.query.program;
      }
    }
    // Location filters
    if (country !== "all") query.country = country;
    if (state !== "all") query.state = state;

    if (city !== "all") {
      if (Array.isArray(city)) {
        query.city = { $in: city };
      } else {
        query.city = city;
      }
    }

    // ✅ Safe Cutoff Filter
    if (startCutoff || endCutoff) {
      const min = startCutoff ? Number(startCutoff) : null;
      const max = endCutoff ? Number(endCutoff) : null;

      query.overallCutoff = {};

      if (min !== null && !isNaN(min)) {
        query.overallCutoff.$gte = min;
      }

      if (max !== null && !isNaN(max)) {
        query.overallCutoff.$lte = max;
      }
    }

    query.interactions = "Admitted";

    // 📦 Get ALL students without pagination
    const students = await Student.find(query)
      .select("-password")
      .sort({ createdAt: -1 })
      .populate([
        { path: "application", select: "_id" },
        { path: "institute", select: "name" }
      ]);

    return res.status(200).json({
      status: true,
      message: 'Students exported successfully',
      data: students,
      totalCount: students.length
    });

  } catch (err: any) {
    console.error("Export Students Error:", err);
    return res.status(500).json({
      status: false,
      message: err.message || "Server error",
    });
  }
};

export const uploadStudentImageByAdmin = async (req: Request, res: Response) => {
  try {
    const { studentId } = req.params;

    // Check if file was uploaded
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No image file uploaded'
      });
    }

    const file = files[0];

    // ✅ Validate file type - Only PNG, WebP, JPEG allowed
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const allowedExtensions = ['.jpg', '.jpeg', '.png', '.webp'];

    const fileExtension = path.extname(file.originalname).toLowerCase();
    const isValidMimeType = allowedMimeTypes.includes(file.mimetype);
    const isValidExtension = allowedExtensions.includes(fileExtension);

    if (!isValidMimeType || !isValidExtension) {
      // Delete the uploaded file if it's invalid
      if (fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }

      return res.status(400).json({
        success: false,
        message: 'Invalid file type. Only PNG, WebP, and JPEG images are allowed.'
      });
    }

    // ✅ Just return the filename - NO database save!
    return res.status(200).json({
      success: true,
      message: 'Student image uploaded successfully',
      data: {
        filename: file.filename
      }
    });

  } catch (error: any) {
    console.error('Error uploading student image by admin:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Internal server error'
    });
  }
};

// Edit student details
export const updateStudent = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updates = req.body;

    // Hash password if it is being updated
    if (updates.password) {
      updates.password = await bcrypt.hash(updates.password, 10);
    }

    const updatedStudent = await Student.findByIdAndUpdate(id, updates, { new: true });

    if (!updatedStudent) {
      return res.status(404).json({ message: "Student not found" });
    }

    res.status(200).json({
      success: true,
      data: updatedStudent
    });

  } catch (err) {
    console.error("Error updating student:", err);
    res.status(500).json({ message: "Internal server error" });
  }
};
// Update ONLY cleanup data
export const updateStudentCleanupData = async (
  req: Request,
  res: Response
) => {
  try {
    const { id } = req.params;
    const updates = { ...req.body };

    if (updates.feedbackRating === "") {
      delete updates.feedbackRating;
    }

    // ============================================================
    // CURRENT STUDENT
    // ============================================================

    const currentStudent = await Student.findById(id).select(
      "studentId instituteId programId year"
    );

    if (!currentStudent) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // ============================================================
    // DUPLICATE ADMISSION NUMBER CHECK
    // ============================================================

    if (
      updates.admissionNumber !== undefined &&
      updates.admissionNumber !== null &&
      String(updates.admissionNumber).trim() !== ""
    ) {
      const existingStudent = await Student.findOne({
        instituteId: currentStudent.instituteId,
        admissionNumber: updates.admissionNumber,
        _id: { $ne: id },
      });

      if (existingStudent) {
        return res.status(400).json({
          success: false,
          message: `Admission Number ${updates.admissionNumber} already exists`,
        });
      }
    }

    // ============================================================
    // YEAR CHANGE VALIDATION & PAYMENT CHECK
    // ============================================================

    const currentYear =
      currentStudent.year !== undefined &&
        currentStudent.year !== null &&
        String(currentStudent.year).trim() !== ""
        ? Number(currentStudent.year)
        : 1;

    const isYearChanged =
      updates.year !== undefined &&
      updates.year !== null &&
      String(updates.year).trim() !== "" &&
      Number(updates.year) !== currentYear;

    // Year must not exceed the total years of the student's program
    if (
      updates.year !== undefined &&
      updates.year !== null &&
      String(updates.year).trim() !== ""
    ) {
      const settingsDoc = await Settings.findOne({
        instituteId: currentStudent.instituteId,
      }).select("courseYears courses");
      const course: any = (settingsDoc?.courses || []).find(
        (c: any) => c && typeof c === "object" && String(c.courseId ?? "").trim() === String(currentStudent.programId ?? "").trim()
      );
      const maxYears = course?.totalYears || settingsDoc?.courseYears || 0;
      const newYear = Number(updates.year);
      if (!Number.isInteger(newYear) || newYear < 1 || (maxYears && newYear > maxYears)) {
        return res.status(400).json({
          success: false,
          message: `Year must be between 1 and ${maxYears || "the program's total years"} for this program`,
        });
      }
    }




    // if (isYearChanged) {
    //   const studentId = currentStudent.studentId;
    //   const instituteId = currentStudent.instituteId;
    //   const programId = currentStudent.programId;
    //   const currentYear = currentStudent.year;

    //   // ==========================================================
    //   // GET FEE STRUCTURE
    //   // ==========================================================

    //   const feeStructure = await FeeConfiguration.findOne({
    //     instituteId,
    //   });

    //   if (!feeStructure) {
    //     throw new Error("Fee structure not found");
    //   }

    //   // ==========================================================
    //   // FIND COURSE
    //   // ==========================================================

    //   const course = feeStructure.courseFeeStructure.find(
    //     (c: any) =>
    //       String(c.courseId).trim() ===
    //       String(programId).trim()
    //   );

    //   if (!course) {
    //     throw new Error(
    //       `Course not found. ProgramId: ${programId}`
    //     );
    //   }

    //   // ==========================================================
    //   // FIND CURRENT YEAR FEE
    //   // ==========================================================

    //   const currentYearFee = course.years.find(
    //     (y: any) =>
    //       Number(y.year) === Number(currentYear)
    //   );

    //   if (!currentYearFee) {
    //     throw new Error(
    //       `Fee structure not found for year ${currentYear}`
    //     );
    //   }

    //   // ==========================================================
    //   // PAYMENT OPTIONS
    //   // ==========================================================

    //   const paymentOptions =
    //     currentYearFee.paymentOptions || [];

    //   if (paymentOptions.length === 0) {
    //     throw new Error(
    //       `No payment options found for year ${currentYear}`
    //     );
    //   }

    //   // ==========================================================
    //   // GET STUDENT PAYMENTS FOR CURRENT YEAR
    //   // ==========================================================

    //   const studentPayments = await TuitionFee.find({
    //     studentId,
    //     instituteId,
    //     courseId: programId,
    //     year: currentYear,
    //   }).sort({
    //     createdAt: 1,
    //   });



    //   if (
    //     !studentPayments ||
    //     studentPayments.length === 0
    //   ) {
    //     throw new Error(
    //       `No payment records found for year ${currentYear}. ` +
    //       `Please complete payment before changing year.`
    //     );
    //   }

    //   // ==========================================================
    //   // GET FIRST PAID PAYMENT
    //   // ==========================================================

    //   const firstPaidPayment =
    //     studentPayments.find(
    //       (payment: any) =>
    //         payment.status === "paid"
    //     );

    //   if (!firstPaidPayment) {
    //     throw new Error(
    //       `No paid payment found for year ${currentYear}. ` +
    //       `Please complete payment before changing year.`
    //     );
    //   }

    //   // ==========================================================
    //   // GET PAYMENT OPTION ID
    //   // ==========================================================

    //   const paymentOptionId =
    //     firstPaidPayment.paymentOptionId;

    //   if (!paymentOptionId) {
    //     throw new Error(
    //       "Payment option not found in the student's paid payment record"
    //     );
    //   }

    //   // ==========================================================
    //   // FIND PAYMENT OPTION CONFIGURATION
    //   // ==========================================================

    //   const paymentOptionConfig =
    //     paymentOptions.find(
    //       (option: any) =>
    //         String(option.paymentOptionId).trim() ===
    //         String(paymentOptionId).trim()
    //     );

    //   if (!paymentOptionConfig) {
    //     throw new Error(
    //       `Payment option ${paymentOptionId} not found in fee structure`
    //     );
    //   }

    //   // ==========================================================
    //   // GET ALL PAYMENTS FOR THIS PAYMENT OPTION
    //   // ==========================================================

    //   const allPayments = await TuitionFee.find({
    //     studentId,
    //     instituteId,
    //     courseId: programId,
    //     year: currentYear,
    //     paymentOptionId,
    //   });


    //   // ==========================================================
    //   // FULL PAYMENT
    //   // ==========================================================

    //   if (
    //     paymentOptionConfig.type === "full_payment"
    //   ) {
    //     const fullPaymentPaid =
    //       allPayments.some(
    //         (payment: any) =>
    //           payment.status === "paid"
    //       );

    //     if (!fullPaymentPaid) {
    //       throw new Error(
    //         "Cannot change year. Full payment is not completed. " +
    //         "Please complete the full payment before proceeding to next year."
    //       );
    //     }
    //   }

    //   // ==========================================================
    //   // INSTALLMENT PAYMENT
    //   // ==========================================================

    //   else if (
    //     paymentOptionConfig.type === "installment"
    //   ) {
    //     const configuredInstallments =
    //       paymentOptionConfig.installments || [];

    //     const totalInstallments =
    //       configuredInstallments.length;

    //     if (totalInstallments === 0) {
    //       throw new Error(
    //         `No installments configured for payment option ${paymentOptionId}`
    //       );
    //     }

    //     // ========================================================
    //     // GET ONLY SUCCESSFULLY PAID PAYMENTS
    //     //
    //     // IMPORTANT:
    //     // Pending / failed payments are ignored.
    //     //
    //     // Example:
    //     //
    //     // Installment 3 -> pending
    //     // Installment 3 -> paid
    //     //
    //     // Result:
    //     // Installment 3 = PAID
    //     // ========================================================

    //     const paidPayments =
    //       allPayments.filter(
    //         (payment: any) =>
    //           payment.status === "paid"
    //       );

    //     // ========================================================
    //     // GET UNIQUE PAID INSTALLMENT NUMBERS
    //     // ========================================================

    //     const paidInstallmentNumbers =
    //       new Set<number>();

    //     paidPayments.forEach(
    //       (payment: any) => {
    //         if (
    //           payment.installmentNumber !== undefined &&
    //           payment.installmentNumber !== null
    //         ) {
    //           paidInstallmentNumbers.add(
    //             Number(payment.installmentNumber)
    //           );
    //         }
    //       }
    //     );

    //     console.log(
    //       "Paid Installment Numbers:",
    //       Array.from(paidInstallmentNumbers)
    //     );

    //     // ========================================================
    //     // FIND PENDING INSTALLMENTS
    //     //
    //     // Compare configured installments against
    //     // successfully paid installment numbers.
    //     // ========================================================

    //     const pendingInstallments =
    //       configuredInstallments.filter(
    //         (installment: any) =>
    //           !paidInstallmentNumbers.has(
    //             Number(installment.number)
    //           )
    //       );

    //     console.log(
    //       "Pending Installments:",
    //       pendingInstallments
    //     );

    //     // ========================================================
    //     // CALCULATE COUNTS
    //     // ========================================================

    //     const paidCount =
    //       totalInstallments -
    //       pendingInstallments.length;

    //     const pendingCount =
    //       pendingInstallments.length;

    //     // ========================================================
    //     // NOT ALL INSTALLMENTS PAID
    //     // ========================================================

    //     if (pendingCount > 0) {
    //       const pendingNumbers =
    //         pendingInstallments
    //           .map(
    //             (installment: any) =>
    //               installment.number
    //           )
    //           .join(", ");

    //       throw new Error(
    //         `Cannot change year. ` +
    //         `${paidCount} of ${totalInstallments} installment(s) paid. ` +
    //         `${pendingCount} installment(s) pending. ` +
    //         `Pending installment(s): ${pendingNumbers}. ` +
    //         `Please complete all payments before proceeding to next year.`
    //       );
    //     }

    //     // ========================================================
    //     // ALL INSTALLMENTS PAID
    //     // ========================================================


    //   }

    //   // ==========================================================
    //   // UNKNOWN PAYMENT TYPE
    //   // ==========================================================

    //   else {
    //     throw new Error(
    //       `Unsupported payment type: ${paymentOptionConfig.type}`
    //     );
    //   }
    // }

    // ============================================================
    // UPDATE STUDENT
    // ============================================================

    const updatedStudent =
      await Student.findByIdAndUpdate(
        id,
        {
          $set: updates,
        },
        {
          new: true,
          runValidators: true,
        }
      );

    return res.status(200).json({
      success: true,
      message:
        "Student cleanup data updated successfully",
      data: updatedStudent,
    });
  } catch (err: any) {
    console.error(
      "Error updating student cleanup data:",
      err
    );

    return res.status(500).json({
      success: false,
      message:
        err.message || "Internal server error",
    });
  }
};



export const changePasswordwithotpverfiedstudent = async (req: any, res: Response) => {
  try {
    // ----------------- Validate -----------------
    const schema = Joi.object({
      email: Joi.string().email().required(),
      newPassword: Joi.string().required(),
      confirmPassword: Joi.string().required(),
      instituteId: Joi.string().required(), // 🔥 add this
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: error.details[0].message,
      });
    }

    const { email, newPassword, confirmPassword, instituteId } = value;

    // ----------------- Check OTP Verified -----------------
    const otpDoc = await Otp.findOne({
      email,
      instituteId,
      verified: true,
    });

    if (!otpDoc) {
      return res.status(400).json({
        success: false,
        message: "OTP not verified or expired",
      });
    }

    // ----------------- Find User -----------------
    const user = await Student.findOne({ email, instituteId });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // ----------------- Decrypt Passwords -----------------
    const decryptedNewPassword = CryptoJS.AES.decrypt(newPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);
    const decryptedConfirmPassword = CryptoJS.AES.decrypt(confirmPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);

    if (!decryptedNewPassword || !decryptedConfirmPassword) {
      return res.status(400).json({
        success: false,
        message: "Invalid password encryption",
      });
    }

    // ----------------- Match Check -----------------
    if (decryptedNewPassword !== decryptedConfirmPassword) {
      return res.status(400).json({
        success: false,
        message: "Passwords do not match",
      });
    }

    // ----------------- HASH Password -----------------
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(decryptedNewPassword, salt);

    // ----------------- UPDATE -----------------
    await Student.findOneAndUpdate(
      { email, instituteId },
      { password: hashedPassword },
      { new: true }
    );

    // ----------------- CLEAN OTP (important 🔥) -----------------
    await Otp.deleteMany({ email, instituteId });

    return res.status(200).json({
      success: true,
      message: "Password changed successfully!",
    });

  } catch (err) {
    console.error("Change Password Error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

export const getLoggedInStudent = async (
  req: StudentAuthRequest,
  res: Response
) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({ success: false });
    }

    const student = await Student.findById(studentId).select(
      "_id firstname lastname email instituteId status mobileNo applicationId"
    );

    if (!student) {
      return res
        .status(404)
        .json({ success: false, message: "Student not found" });
    }


    const settingsDoc = await Settings.findOne({
      instituteId: student.instituteId,
    }).select("-__v -logo -applicationFee");



    const formManagerDoc = await FormManage.findOne({
      instituteId: student.instituteId,
    }).select("-__v");

    return res.status(200).json({
      success: true,
      data: {
        student,
        settings: settingsDoc || {},
        formManager: formManagerDoc || {},
      },
    });
  } catch (err) {
    console.error("getLoggedInStudent error:", err);
    return res.status(500).json({ success: false });
  }
};


export const getpaymentrelateddata = async (
  req: StudentAuthRequest,
  res: Response
) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({ success: false });
    }

    const student = await Student.findById(studentId).select(
      "_id firstname lastname email mobileNo applicationId instituteId"
    );

    if (!student) {
      return res
        .status(404)
        .json({ success: false, message: "Student not found" });
    }


    const application = await Application.findOne({
      applicationId: student.applicationId,
    }).select("formStatus paymentStatus");

    if (!application) {
      return res.status(404).json({
        success: false,
        message: "Application not found",
      });
    }


    if (application.formStatus !== "Complete") {
      return res.status(400).json({
        success: false,
        message: "Please complete your application before proceeding to payment.",
      });
    }


    const settingsDoc = await Settings.findOne({
      instituteId: student.instituteId,
    }).select("applicationFee gstPercentage paymentMethod");


    const applicationFee = settingsDoc?.applicationFee ?? 0;

    // ✅ HANDLE ZERO FEE
    if (applicationFee === 0) {
      return res.status(400).json({
        success: false,
        message: "Application payment is not required.",
      });
    }
    const gstPercentage = settingsDoc?.gstPercentage ?? 0;
    const gstAmount = (applicationFee * gstPercentage) / 100;
    const totalAmount = applicationFee + gstAmount;

    return res.status(200).json({
      success: true,
      data: {
        name: `${student.firstname} ${student.lastname}`.trim(),
        email: student.email,
        mobileNo: student.mobileNo,
        applicationId: student.applicationId,
        amount: applicationFee,
        gstAmount: gstAmount,
        applicationFee: totalAmount || 0,
        paymentMethod: settingsDoc?.paymentMethod,
        gstPercentage
      },
    });
  } catch (err) {
    console.error("getpaymentrelateddata error:", err);
    return res.status(500).json({ success: false });
  }
};

export const getReceiptData = async (
  req: StudentAuthRequest,
  res: Response
) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({ success: false });
    }

    // 🔹 Get Student
    const student = await Student.findById(studentId)
      .select("_id firstname lastname email mobileNo applicationId instituteId studentId")
      .populate({
        path: "institute",
        select: "name instituteId",
      });

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // 🔹 Get Application
    const application = await Application.findOne({
      studentId: student.studentId,
      applicationId: student.applicationId,
      instituteId: student.instituteId,
    }).select("program academicYear paymentStatus");

    // 🔹 Get Payment (latest paid one)
    const payment = await Payments.findOne({
      studentId: student.studentId,
      applicationId: student.applicationId,
      instituteId: student.instituteId,
      status: "paid",
    }).sort({ createdAt: -1 });



    if (!payment) {
      return res.status(404).json({
        success: false,
        errorCode: "PAYMENT_NOT_INITIATED",
        message: "Payment not initiated yet.",
        data: null,
      });
    }

    // ❌ Payment Not Completed
    if (payment.status !== "paid") {
      return res.status(400).json({
        success: false,
        errorCode: "PAYMENT_NOT_COMPLETED",
        message: `Payment status is '${payment.status}'.`,
        data: null,
      });
    }




    return res.status(200).json({
      success: true,
      data: {
        paymentDate: payment.createdAt,
        instituteName: (student as any).institute?.name,
        // Student
        name: `${student.firstname} ${student.lastname}`.trim(),
        email: student.email,
        mobileNo: student.mobileNo,

        // Application
        applicationId: student.applicationId,
        program: application?.program,
        academicYear: application?.academicYear,

        // Payment
        applicationFee: payment.amount,
        gstAmount: payment?.gstAmount ? payment?.gstAmount : 0,
        totalAmount: payment?.totalAmount ? payment?.totalAmount : payment.amount,
        paymentId: payment.paymentId,
        orderId: payment.orderId,
        transactionId: payment._id,
        paymentMethod: payment.gateway,
        paymentStatus: payment.status,
      },
    });
  } catch (err) {
    console.error("getReceiptData error:", err);
    return res.status(500).json({ success: false });
  }
};

export const changePassword = async (req: StudentAuthRequest, res: Response) => {
  try {
    // ---------- Validation ----------
    const schema = Joi.object({
      oldPassword: Joi.string().allow(null, ""),
      newPassword: Joi.string().min(6).required(),
      confirmPassword: Joi.string().required(),
    });


    const { error, value } = schema.validate(req.body);
    if (error) return res.status(400).json({ message: error.message });

    const { oldPassword, newPassword, confirmPassword } = value;

    // ---------- Find User ----------
    const userId = req.student?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const user = await Student.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    // ---------- Verify Old Password ----------
    if (oldPassword) {
      let decryptedOldPassword: string;
      try {
        decryptedOldPassword = CryptoJS.AES.decrypt(oldPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);
        if (!decryptedOldPassword) throw new Error();
      } catch {
        return res.status(400).json({ message: "Invalid old password encryption" });
      }

      const isOldMatch = await user.comparePassword(decryptedOldPassword);
      if (!isOldMatch) return res.status(400).json({ message: "Old password is incorrect" });
    }

    // ---------- Decrypt New + Confirm Password ----------
    let decryptedNewPassword: string;
    let decryptedConfirmPassword: string;

    try {
      decryptedNewPassword = CryptoJS.AES.decrypt(newPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);
      decryptedConfirmPassword = CryptoJS.AES.decrypt(confirmPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);

      if (!decryptedNewPassword || !decryptedConfirmPassword) {
        return res.status(400).json({ message: "Invalid password encryption" });
      }
    } catch {
      return res.status(400).json({ message: "Invalid password encryption" });
    }

    // ---------- Check match ----------
    if (decryptedNewPassword !== decryptedConfirmPassword) {
      return res.status(400).json({ message: "New password and confirm password do not match" });
    }

    // ---------- Prevent same as old ----------
    if (oldPassword) {
      const isSameAsOld = await user.comparePassword(decryptedNewPassword);
      if (isSameAsOld) {
        return res.status(400).json({ message: "New password must be different from old password" });
      }
    }

    // ---------- Hash the new password ----------
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(decryptedNewPassword, salt);

    // ---------- Update password only ----------
    await Student.findByIdAndUpdate(
      user._id,
      { password: hashedPassword },
      { new: true } // optional, returns the updated doc if needed
    );

    return res.status(200).json({ message: "Password changed successfully!" });

  } catch (err: any) {
    console.error("Change Password Error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
export const deleteStudent = async (req: Request, res: Response) => {
  const { id } = req.params;
  await Student.findByIdAndDelete(id);
  res.status(200).json({ success: true });
};


export const getStudentWithToken = async (req: StudentAuthRequest, res: Response) => {
  try {
    const studentId = req.student?.id;

    if (!studentId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized: No student ID found"
      });
    }

    const student = await Student.findById(studentId)
      .select("-password")
      .populate({ path: "institute", select: "name instituteName" });

    console.log(student, "student")

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found"
      });
    }

    const hideTuitionFee =
      student.admissionQuota?.toLowerCase() === "government" &&
      ["sc", "st"].includes(student.community?.toLowerCase() || "");

    const settings = await Settings.findOne({
      instituteId: student.instituteId,
    }).select("logo");


    const instituteName =
      (student as any).institute?.name ??
      "";
    const insuitelogo = settings?.logo || null;

    const SPECIAL_INSTITUTE_IDS = [
      "INS-3-ZXYXKM",
      "INS-ESTKLHCB",
      "INS-DHJMFQ6G",
    ];
    const showHostelFeePayment = student.hostelWilling === true;

    const showTuitionFeePayment = SPECIAL_INSTITUTE_IDS.includes(
      student.instituteId
    );




    return res.status(200).json({
      success: true,
      data: {
        student: {
          id: student._id,
          studentId: student.studentId,
          firstname: student.firstname,
          dontshowtutionfee: hideTuitionFee,
          lastname: student.lastname,
          insuitelogo,
          instituteName,
          shownturtionfeepayment: showTuitionFeePayment,
          showhostelfeepayment: showHostelFeePayment,
        },
      }
    });

  } catch (error: any) {
    console.error("Error getting student with token:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Internal server error"
    });
  }
};




/**
 * Bulk change program of all students of one program in an institute.
 * Also updates programId on the students' applications.
 * POST /student/bulk-program-change
 * body: { instituteId?, fromProgramId, toProgramId, confirmText, dryRun? }
 */
export const bulkChangeStudentProgram = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    const role = user?.role;

    if (role !== "superadmin" && role !== "admin") {
      return res.status(403).json({ success: false, message: "You are not allowed to change programs in bulk" });
    }

    const { fromProgramId, toProgramId, confirmText, dryRun } = req.body || {};
    // Superadmin chooses the college; admin is locked to their own institute
    const instituteId = role === "superadmin" ? req.body?.instituteId : user.instituteId;

    if (!instituteId || instituteId === "all") {
      return res.status(400).json({ success: false, message: "Please select a college" });
    }
    if (instituteId !== BULK_PROGRAM_CHANGE_INSTITUTE_ID) {
      return res.status(403).json({ success: false, message: "Bulk program change is not enabled for this college" });
    }
    if (!fromProgramId) {
      return res.status(400).json({ success: false, message: "Please select the current program" });
    }

    const studentFilter = { instituteId, programId: String(fromProgramId).trim() };
    const students = await Student.find(studentFilter).select("applicationId");
    const applicationIds = students.map((s: any) => s.applicationId).filter(Boolean);

    // Count only: needs just the current program
    if (dryRun) {
      return res.status(200).json({
        success: true,
        data: { students: students.length, applications: applicationIds.length },
      });
    }

    if (!toProgramId) {
      return res.status(400).json({ success: false, message: "Please select the new program" });
    }
    if (String(fromProgramId).trim() === String(toProgramId).trim()) {
      return res.status(400).json({ success: false, message: "New program must be different from the current program" });
    }

    const settings = await Settings.findOne({ instituteId }).select("courses");
    const newCourse: any = (settings?.courses || []).find(
      (c: any) => c && typeof c === "object" && String(c.courseId ?? "").trim() === String(toProgramId).trim()
    );
    if (!newCourse) {
      return res.status(400).json({ success: false, message: "New program does not exist in this college's settings" });
    }

    if (String(confirmText ?? "").trim().toLowerCase() !== "bulk promote") {
      return res.status(400).json({ success: false, message: 'Type "bulk promote" to confirm' });
    }
    if (students.length === 0) {
      return res.status(404).json({ success: false, message: "No students found in the selected program" });
    }

    const studentResult = await Student.updateMany(studentFilter, {
      $set: { programId: String(toProgramId).trim() },
    });

    let applicationsUpdated = 0;
    if (applicationIds.length > 0) {
      const appResult = await Application.updateMany(
        { instituteId, applicationId: { $in: applicationIds } },
        { $set: { programId: String(toProgramId).trim(), program: newCourse.name } }
      );
      applicationsUpdated = appResult.modifiedCount;
    }

    return res.status(200).json({
      success: true,
      message: `${studentResult.modifiedCount} student(s) and ${applicationsUpdated} application(s) moved to the new program`,
      data: { students: studentResult.modifiedCount, applications: applicationsUpdated },
    });
  } catch (err) {
    console.error("Error in bulk program change:", err);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
};


/* ============================================================
 * BULK YEAR PROMOTE
 * POST /student/bulk-year-promote
 * body: { instituteId?, programId?, fromYear, confirmText, dryRun? }
 * Moves active students of fromYear -> fromYear + 1. Fees are not checked.
 * A dryRun without fromYear returns only the student count of the program.
 * ============================================================ */
export const bulkPromoteStudentYear = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    const role = user?.role;

    if (role !== "superadmin" && role !== "admin") {
      return res.status(403).json({ success: false, message: "You are not allowed to promote students in bulk" });
    }

    const { programId, confirmText, dryRun } = req.body || {};
    const instituteId = role === "superadmin" ? req.body?.instituteId : user.instituteId;
    const fromYear = Number(req.body?.fromYear);

    if (!instituteId || instituteId === "all") {
      return res.status(400).json({ success: false, message: "Please select a college" });
    }
    if (dryRun && !req.body?.fromYear) {
      const countFilter: Record<string, any> = { instituteId, status: "active" };
      if (programId && programId !== "all") countFilter.programId = String(programId).trim();
      const total = await Student.countDocuments(countFilter);
      return res.status(200).json({ success: true, data: { total } });
    }
    if (!Number.isInteger(fromYear) || fromYear < 1 || fromYear > 5) {
      return res.status(400).json({ success: false, message: "Please select a valid year to promote from" });
    }
    const toYear = fromYear + 1;

    const settings = await Settings.findOne({ instituteId }).select("courseYears courses");
    const globalYears = settings?.courseYears || 0;
    const totalYearsOf = (pid?: string): number => {
      const course: any = (settings?.courses || []).find(
        (c: any) => c && typeof c === "object" && String(c.courseId ?? "").trim() === String(pid ?? "").trim()
      );
      return course?.totalYears || globalYears;
    };

    const filter: Record<string, any> = { instituteId, status: "active" };
    if (programId && programId !== "all") filter.programId = String(programId).trim();
    filter.year = fromYear === 1
      ? { $in: ["1", "", null] }
      : String(fromYear);
    // students without a year are treated as year 1
    if (fromYear === 1) {
      delete filter.year;
      filter.$or = [{ year: "1" }, { year: "" }, { year: null }, { year: { $exists: false } }];
    }

    const students: any[] = await Student.find(filter).select(
      "firstname lastname studentId programId"
    );

    const eligibleIds: any[] = [];
    const skipped: { _id: string; name: string; studentId: string; reason: string }[] = [];

    for (const st of students) {
      const maxYears = totalYearsOf(st.programId);
      if (maxYears && toYear > maxYears) {
        skipped.push({
          _id: String(st._id),
          name: `${st.firstname ?? ""} ${st.lastname ?? ""}`.trim(),
          studentId: st.studentId,
          reason: `Already in final year (${maxYears}-year program)`,
        });
        continue;
      }
      eligibleIds.push(st._id);
    }

    const summary = {
      fromYear,
      toYear,
      total: students.length,
      eligible: eligibleIds.length,
      skippedCount: skipped.length,
      skipped,
    };

    if (dryRun) {
      return res.status(200).json({ success: true, data: summary });
    }

    if (String(confirmText ?? "").trim().toLowerCase() !== "bulk promote") {
      return res.status(400).json({ success: false, message: 'Type "bulk promote" to confirm' });
    }
    if (eligibleIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No students can be promoted (all are skipped)",
        data: summary,
      });
    }

    const result = await Student.updateMany(
      { _id: { $in: eligibleIds } },
      { $set: { year: String(toYear) } }
    );

    return res.status(200).json({
      success: true,
      message: `${result.modifiedCount} student(s) promoted to year ${toYear}, ${skipped.length} skipped`,
      data: { ...summary, promoted: result.modifiedCount },
    });
  } catch (err) {
    console.error("Error in bulk year promote:", err);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
};
