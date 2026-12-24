import { Request, Response } from 'express';
import Lead from './model';
import User from '../auth/auth.model';
import { createLeadSchema } from './lead.sanitize';
import Application from '../applications/model';
import { AuthRequest } from '../../middlewares/auth';
import multer from "multer";
import Settings from '../settings/model';
import mongoose from "mongoose";
import Student from '../students/model';
import Other from '../others/model'
import Permission from '../permissions/model';
import axios from 'axios';
import moment from "moment-timezone";

const upload = multer({
  dest: "uploads/",
});
const SibApiV3Sdk = require("sib-api-v3-sdk");
const VERIFY_TOKEN = "hikaverify123";
const defaultClient = SibApiV3Sdk.ApiClient.instance;
defaultClient.authentications["api-key"].apiKey = process.env.BREVO_API_KEY;
const emailApi = new SibApiV3Sdk.TransactionalEmailsApi();
const sendLeadConfirmationEmail = async (
  email: string,
  name: string,
  program: string
) => {
  const emailData = {
    sender: { email: "no-reply@sonatech.ac.in", name: "HIKA" },
    to: [{ email, name: name || "Student" }],
    subject: "Enquiry Received – We Will Contact You Soon",
    htmlContent: `
      <div style="font-family: Arial, sans-serif; padding: 20px;">
        <h2>Thank You for Your Enquiry</h2>
        <p>Hello <b>${name || "Student"}</b>,</p>
        <p>We have successfully received your enquiry for the program <b>${program}</b>.</p>
        <p>Our team will contact you shortly.</p>
        <br/>
        <p>Thank you for choosing us.</p>
        <hr />
        <p style="font-size: 12px; color: #555;">
          Sona Institute — Admissions Team
        </p>
      </div>
    `,
  };

  await emailApi.sendTransacEmail(emailData);
};

const FB_PAGE_ACCESS_TOKEN = "EAANg7nXAZBoMBTZAOAcPde2LGxADXEhEZBDhwjkeosExHiVLu8M9we3lYmsrWV3xwa1uegje0nKGgW3ytObVi2XYAtbibiYOH5OsvS5ZCEzNr47dih70Cvh870Puc0GetVelj7eEbbdMWtShmnarZAKCZBgHef3q9zCS4YZB4ureZCRGZAQjmuWae5ZC97fYj0zcs9SG3ZBaAJqslotmK2cw1CTJWaqRvhzD1efA5Xae1MTIr16w7PXZCBZCw0n8vGv17nSRSJYAP8jMDMnsZD";
const FB_INSTITUTE_ID = "INS-0VVEACMY";

const generateLeadId = async (instituteId: string) => {
  const random = Math.random().toString(16).substring(2, 8).toUpperCase();
  return `${instituteId}-LE-${random}`;
};

const generateUniqueLeadId = async (instituteId: string) => {
  let leadId;
  let exists = true;

  while (exists) {
    const random = Math.random().toString(16).substring(2, 8).toUpperCase();
    leadId = `${instituteId}-LE-${random}`;

    const existing = await Lead.findOne({ leadId });
    if (!existing) {
      exists = false;
    }
  }

  return leadId;
};

export const createLead = async (req: AuthRequest, res: Response) => {

  const { error, value } = createLeadSchema.validate(req.body);


  if (error) return res.status(400).json({ message: error.message });
  if (!value.followUpDate) {
    value.followUpDate = new Date();
  }
  const createdBy = req.user?.id;
  if (!createdBy) return res.status(401).json({ message: 'Not authorized' });

  const instituteId = req.body.instituteId || req.user?.instituteId;

  const settings = await Settings.findOne({ instituteId });

  const selectedCourse = settings?.courses?.find(
    (course: any) => course.courseId === value.programId
  );

  if (!selectedCourse) {
    return res.status(400).json({ message: "Invalid programId" });
  }

  value.program = selectedCourse.name;
  value.programId = selectedCourse.courseId;

  const existingLeads = await Lead.find({
    phoneNumber: value.phoneNumber,
  });

  let duplicateReason = null;

  if (existingLeads.length > 0) {

    duplicateReason = `A lead with this phone number already exists in our Software. Please review before follow-up.`;
  }

  const user = await User.findById(createdBy).lean();

  const calltaken = (value.counsellorName || `${user?.firstname || ""} ${user?.lastname || ""}`).trim();
  const firstFollowUp = {
    status: value.status,
    calltaken,
    communication: value.communication,
    followUpDate: value.followUpDate,
    description: value.description,
    createdBy
  };



  const lead = await Lead.create({
    ...value, createdBy, instituteId, followups: [firstFollowUp], isduplicate: existingLeads.length > 0,
    duplicateReason,
  });

  if (value.applicationId) {
    // 1️⃣ Update Application & STORE result
    const application = await Application.findOneAndUpdate(
      { applicationId: value.applicationId },
      {
        $set: {
          leadId: lead.leadId,
          interactions: lead.status,
        },
      },
      { new: true }
    );

    // 2️⃣ Sync Student
    if (application?.studentId) {
      await Student.findOneAndUpdate(
        { studentId: application.studentId },
        { interactions: application.interactions },
        { new: true }
      );
    }
  }



  res.json(lead);
};


export const createThirdPartyLead = async (
  req: AuthRequest,
  res: Response
) => {
  req.body.instituteId = req.user?.instituteId;

  const { error, value } = createLeadSchema.validate(req.body);
  if (error) return res.status(400).json({ message: error.message });

  const createdBy = req.user?._id;
  const instituteId = req.user?.instituteId;

  if (!createdBy || !instituteId) {
    return res.status(401).json({ message: "Unauthorized user" });
  }
  if (instituteId === "INS-DHJMFQ6G" && !value.programId) {
    value.programId = "GMBA5H7KQZ";
  }
  let programName = "";

  if (value.programId) {
    const settings = await Settings.findOne({ instituteId });

    const selectedCourse = settings?.courses?.find(
      (course: any) => course.courseId === value.programId
    );

    if (!selectedCourse) {
      return res.status(400).json({ message: "Invalid programId" });
    }

    programName = selectedCourse.name;

    // ✅ assign back
    value.programId = selectedCourse.courseId;
    value.program = selectedCourse.name;
  }
  const existingLeads = await Lead.find({
    phoneNumber: value.phoneNumber,
  });

  const duplicateReason =
    existingLeads.length > 0
      ? "A lead with this phone number already exists in our Software."
      : null;

  const fullName = `${req.user?.firstname || ""} ${req.user?.lastname || ""
    }`.trim();

  const now = new Date();

  // ✅ Default Followup
  const firstFollowUp = {
    status: "New",
    calltaken: fullName || "Third Party Vendor",
    communication: "Phone",
    followUpDate: now,
    description: `Lead given by ${fullName || "Third Party Vendor"}`,
    createdBy
  };

  const lead = await Lead.create({
    ...value,

    // 🔥 Force system controlled fields
    status: "New",
    leadSource: "online",
    createdBy,
    instituteId,
    communication: "Phone",
    followups: [firstFollowUp],
    followUpDate: now,
    isduplicate: existingLeads.length > 0,
    duplicateReason,
  });

  res.json({
    success: true,
    message: "Lead created successfully",
    leadId: lead.leadId,
  });
};

// export const bulkUploadLeads = async (req: any, res: any) => {
//   let filePath: string | null = null;

//   try {
//     // ============================
//     // ✅ BASIC VALIDATION
//     // ============================

//     if (!req.file) {
//       return res.status(400).json({
//         success: false,
//         message: "CSV file required",
//       });
//     }

//     const createdBy = req.user?.id;
//     const instituteId = req.user?.instituteId;

//     if (!createdBy || !instituteId) {
//       return res.status(401).json({
//         success: false,
//         message: "Unauthorized",
//       });
//     }

//     filePath = path.resolve(req.file.path);
//     const rows: any[] = [];

//     // ============================
//     // ✅ READ CSV
//     // ============================

//     await new Promise((resolve, reject) => {
//       fs.createReadStream(filePath!)
//         .pipe(csv())
//         .on("data", (data) => rows.push(data))
//         .on("end", resolve)
//         .on("error", reject);
//     });

//     if (!rows.length) {
//       fs.unlinkSync(filePath);
//       return res.status(400).json({
//         success: false,
//         message: "CSV is empty",
//       });
//     }

//     // ============================
//     // ✅ HELPER: SAFE DATE PARSER
//     // ============================

//     const parseValidDate = (value: any): Date | null => {
//       if (!value || value === "") return null;
//       const date = new Date(value);
//       return isNaN(date.getTime()) ? null : date;
//     };

//     // ============================
//     // ✅ STEP 1: BASIC SHEET VALIDATION
//     // ============================

//     const errors: { row: number; field: string; message: string }[] = [];

//     rows.forEach((row, index) => {
//       const rowNumber = index + 2;

//       let phone = row.phoneNumber?.toString().trim();

//       if (!phone) {
//         errors.push({
//           row: rowNumber,
//           field: "phoneNumber",
//           message: "Phone number is required",
//         });
//         return;
//       }

//       // Remove non-digits
//       phone = phone.replace(/\D/g, "");

//       if (phone.length !== 10) {
//         errors.push({
//           row: rowNumber,
//           field: "phoneNumber",
//           message: "Phone number must be exactly 10 digits",
//         });
//         return;
//       }

//       row.phoneNumber = phone;

//       if (!row.candidateName || row.candidateName.trim() === "") {
//         errors.push({
//           row: rowNumber,
//           field: "candidateName",
//           message: "Candidate name is required",
//         });
//       }
//     });

//     if (errors.length > 0) {
//       fs.unlinkSync(filePath);
//       return res.status(400).json({
//         success: false,
//         message: "Sheet validation failed",
//         errors,
//       });
//     }

//     // ============================
//     // ✅ STEP 2: CHECK DB DUPLICATES
//     // ============================

//     const phoneNumbers = rows.map((r) => r.phoneNumber);

//     const existingLeads = await Lead.find({
//       phoneNumber: { $in: phoneNumbers },
//       instituteId,
//     }).select("phoneNumber leadId");

//     const existingMap = new Map<string, string>();

//     existingLeads.forEach((lead: any) => {
//       existingMap.set(lead.phoneNumber, lead.leadId);
//     });

//     // ============================
//     // ✅ STEP 3: PREPARE INSERT DATA
//     // ============================

//     const leadsToInsert = [];
//     const sheetTracker = new Map<string, number>();

//     for (const row of rows) {

//       // 🔹 Track sheet duplicate count
//       const count = sheetTracker.get(row.phoneNumber) || 0;
//       sheetTracker.set(row.phoneNumber, count + 1);

//       const isSheetDuplicate = count > 0;
//       const isSystemDuplicate = existingMap.has(row.phoneNumber);

//       const isDuplicate = isSheetDuplicate || isSystemDuplicate;

//       let duplicateReason = null;

//       if (isSystemDuplicate) {
//         duplicateReason = "A lead with this phone number already exists in our Software. Please review before follow-up.";
//       } else if (isSheetDuplicate) {
//         duplicateReason = "A lead with this phone number already exists in our Software. Please review before follow-up.";
//       }

//       const leadId = await generateUniqueLeadId(instituteId);

//       const safeDOB = parseValidDate(row.dateOfBirth);
//       const safeFollowUpDate = parseValidDate(row.followUpDate);

//       const followUp = {
//         status: row.status || "New",
//         communication: row.communication || "Offline",
//         followUpDate: safeFollowUpDate,
//         description: row.description || "",
//         calltaken: row.counsellorName || "",
//       };

//       leadsToInsert.push({
//         leadId,
//         instituteId,
//         program: row.program || "",
//         candidateName: row.candidateName.trim(),
//         ugDegree: row.ugDegree || "",
//         phoneNumber: row.phoneNumber,
//         email: row.email || "",
//         dateOfBirth: safeDOB,
//         country: row.country || "",
//         state: row.state || "",
//         city: row.city || "",
//         counsellorName: row.counsellorName || "",
//         leadSource: row.leadSource || "offline",
//         status: row.status || "New",
//         communication: row.communication || "Offline",
//         followUpDate: safeFollowUpDate,
//         description: row.description || "",
//         followups: [followUp],
//         createdBy,
//         isduplicate: isDuplicate,
//         duplicateReason,
//       });
//     }

//     // ============================
//     // ✅ STEP 4: INSERT
//     // ============================

//     const insertedLeads = await Lead.insertMany(leadsToInsert, {
//       ordered: false,
//     });

//     fs.unlinkSync(filePath);

//     return res.json({
//       success: true,
//       message: "Bulk upload completed successfully 🚀",
//       totalRows: rows.length,
//       inserted: insertedLeads.length,
//       duplicatesInSystem: existingLeads.length,
//     });

//   } catch (error) {
//     console.error("Bulk Upload Error:", error);

//     if (filePath && fs.existsSync(filePath)) {
//       fs.unlinkSync(filePath);
//     }

//     return res.status(500).json({
//       success: false,
//       message: "Bulk upload failed",
//     });
//   }
// };



// export const createLeadfromonline = async (req: AuthRequest, res: Response) => {
//   const { error, value } = createLeadSchema.validate(req.body);
//   if (error) {
//     return res.status(400).json({
//       success: false,
//       message: error.message,
//     });
//   }

//   const instituteId = req.body.instituteId;

//   // Find all existing leads with the same phone number for this institute
//   const existingLeads = await Lead.find({
//     phoneNumber: value.phoneNumber,
//     instituteId,
//   });

//   let duplicateReason = null;

//   if (existingLeads.length > 0) {
//     // Collect all existing lead IDs
//     const duplicateLeadIds = existingLeads.map(lead => lead.leadId.toString());

//     // Set duplicate reason
//     duplicateReason = `A lead with this phone number already exists in our system (${existingLeads.length} duplicate${existingLeads.length > 1 ? 's' : ''}). Existing Lead IDs: ${duplicateLeadIds.join(", ")}. Please review before follow-up.`;
//   }

//   const firstFollowUp = {
//     status: value.status || "New",
//     calltaken: value.calltaken || "",
//     communication: value.communication || "Online",
//     followUpDate: value.followUpDate ? new Date(value.followUpDate) : new Date(),
//     description: value.description || "This lead enquiry has come from online",
//   };

//   const lead = await Lead.create({
//     ...value,
//     instituteId,
//     followups: [firstFollowUp],
//     isduplicate: existingLeads.length > 0,
//     duplicateReason,
//   });

//   return res.status(201).json({
//     success: true,
//     message: "Enquiry submitted successfully",
//     data: lead,

//   });
// };


// export const createLeadfromonline = async (req: AuthRequest, res: Response) => {
//   const { error, value } = createLeadSchema.validate(req.body);

//   if (error) {
//     return res.status(400).json({
//       success: false,
//       message: error.message,
//     });
//   }

//   const { instituteId, phoneNumber } = value;

//   try {
//     const existingLead = await Lead.findOne({ instituteId, phoneNumber });

//     // 🚨 DUPLICATE
//     if (existingLead) {
//       return res.status(409).json({
//         success: false,                 // important
//         alreadyEnquired: true,
//         message: "You have already enquired. Our team will respond to you shortly.",
//         data: existingLead,
//       });
//     }

//     const firstFollowUp = {
//       status: value.status || "New",
//       calltaken: value.calltaken || "",
//       communication: value.communication || "Online",
//       followUpDate: value.followUpDate ? new Date(value.followUpDate) : new Date(),
//       description: value.description || "This lead enquiry has come from online",
//     };

//     const lead = await Lead.create({
//       ...value,
//       instituteId,
//       followups: [firstFollowUp],
//       isduplicate: false,
//       duplicateReason: null,
//     });

//     // ✅ CREATED
//     return res.status(201).json({
//       success: true,
//       alreadyEnquired: false,
//       message: "Enquiry submitted successfully. Our team will contact you shortly.",
//       data: lead,
//     });

//   } catch (err) {
//     console.error(err);
//     return res.status(500).json({
//       success: false,
//       message: "Unable to submit enquiry. Please try again later.",
//     });
//   }
// };


export const createLeadfromonline = async (req: Request, res: Response) => {
  const { error, value } = createLeadSchema.validate(req.body);

  if (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  const { instituteId, phoneNumber, programId } = value;

  try {

    let programName = "";

    if (programId) {
      const settings = await Settings.findOne({ instituteId });

      const selectedCourse = settings?.courses?.find(
        (course: any) => course.courseId === programId
      );

      if (!selectedCourse) {
        return res.status(400).json({
          success: false,
          message: "Invalid programId",
        });
      }

      programName = selectedCourse.name;

      // ✅ assign back
      value.programId = selectedCourse.courseId;
      value.program = selectedCourse.name;
    }
    // 🔍 Check Duplicate
    const existingLead = await Lead.findOne({ instituteId, phoneNumber });

    if (existingLead) {
      return res.status(409).json({
        success: false,
        alreadyEnquired: true,
        message:
          "You have already enquired. Our team will respond to you shortly.",
        data: existingLead,
      });
    }

    // 📝 First Followup
    const firstFollowUp = {
      status: value.status || "New",
      calltaken: value.calltaken || "",
      communication: value.communication || "Online",
      followUpDate: value.followUpDate
        ? new Date(value.followUpDate)
        : new Date(),
      description:
        value.description || "This lead enquiry has come from online",
    };

    // ✅ Create Lead
    const lead = await Lead.create({
      ...value,
      instituteId,
      followups: [firstFollowUp],
      isduplicate: false,
      duplicateReason: null,
    });

    // 📧 Send Confirmation Email (Don't break if fails)
    try {
      if (value.email) {
        await sendLeadConfirmationEmail(
          value.email,
          value.candidateName,
          value.program
        );
      }
    } catch (mailError) {
      console.error("Lead email sending failed:", mailError);
    }

    // 🎉 Success Response
    return res.status(201).json({
      success: true,
      alreadyEnquired: false,
      message:
        "Enquiry submitted successfully. Our team will contact you shortly.",
      data: lead,
    });
  } catch (err) {
    console.error("Lead creation error:", err);
    return res.status(500).json({
      success: false,
      message: "Unable to submit enquiry. Please try again later.",
    });
  }
};



// export const updateProgramIdsForOldLeads = async (req: Request, res: Response) => {
//   const { instituteId } = req.body;

//   if (!instituteId) {
//     return res.status(400).json({
//       success: false,
//       message: "instituteId is required"
//     });
//   }

//   try {
//     // Get settings to fetch course mapping
//     const settings = await Settings.findOne({ instituteId });

//     if (!settings || !settings.courses) {
//       return res.status(404).json({
//         success: false,
//         message: "Settings not found for this institute"
//       });
//     }

//     // Create mapping from program name to courseId
//     const courseMapping: Record<string, string> = {};
//     settings.courses.forEach((course: any) => {
//       courseMapping[course.name] = course.courseId;
//     });

//     // Find all leads without programId
//     const leadsToUpdate = await Lead.find({
//       instituteId,
//       program: { $exists: true, $ne: "" },
//       $or: [
//         { programId: { $exists: false } },
//         { programId: null },
//         { programId: "" }
//       ]
//     });

//     let updatedCount = 0;
//     let notFoundCount = 0;
//     const notFoundPrograms: Array<{ leadId: string; program: string; candidateName: string }> = [];

//     // Update each lead
//     for (const lead of leadsToUpdate) {
//       const programName = lead.program;

//       // ✅ Check if programName exists and is a string
//       if (programName && typeof programName === 'string') {
//         const courseId = courseMapping[programName];

//         if (courseId) {
//           await Lead.updateOne(
//             { _id: lead._id },
//             { $set: { programId: courseId } }
//           );
//           updatedCount++;
//         } else {
//           notFoundCount++;
//           notFoundPrograms.push({
//             leadId: lead.leadId,
//             program: programName,
//             candidateName: lead.candidateName
//           });
//         }
//       } else {
//         notFoundCount++;
//         notFoundPrograms.push({
//           leadId: lead.leadId,
//           program: lead.program || "No program name",
//           candidateName: lead.candidateName
//         });
//       }
//     }

//     return res.status(200).json({
//       success: true,
//       message: `Updated ${updatedCount} leads successfully`,
//       stats: {
//         totalLeadsFound: leadsToUpdate.length,
//         updated: updatedCount,
//         notMatched: notFoundCount
//       },
//       notMatchedPrograms: notFoundPrograms
//     });

//   } catch (error: any) {
//     console.error("Error updating leads:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Failed to update leads",
//       error: error.message
//     });
//   }
// };
// Export middleware
export const uploadMiddleware = upload.single("file");

export const getduplicateLeads = async (req: AuthRequest, res: Response) => {
  try {
    const { phoneNumber } = req.query;
    const user = req.user;

    if (!phoneNumber) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required",
      });
    }

    // ✅ Fetch leads by phone number
    const leads = await Lead.find({ phoneNumber })
      .sort({ createdAt: -1 })
      .populate([
        { path: "creator", select: "firstname lastname instituteId role" },
        { path: "institute", select: "name" },
      ]);

    // ✅ Separate original & duplicate
    const originalData = leads.filter((lead) => lead.isduplicate === false);
    const duplicateData = leads.filter((lead) => lead.isduplicate === true);

    res.status(200).json({
      success: true,
      message: "Duplicate leads fetched successfully",
      totalCount: leads.length,
      originalCount: originalData.length,
      duplicateCount: duplicateData.length,
      originalData,
      duplicateData,
    });

  } catch (error: any) {
    console.error("Error fetching duplicate leads:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};


export const getLeadsByPhoneSimple = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: "Not authorized" });
    }

    const { phone, instituteId: qInstituteId } = req.query;

    const normalizedPhone = String(phone ?? "").replace(/\D/g, "").slice(-10);
    if (normalizedPhone.length < 10) {
      return res.status(400).json({
        success: false,
        message: "A valid 10-digit phone number is required",
      });
    }

    const instituteId =
      (user.role === "superadmin"
        ? (qInstituteId as string) || user.instituteId
        : user.instituteId) || (qInstituteId as string | undefined);

    if (!instituteId) {
      return res.status(400).json({ success: false, message: "Institute id missing" });
    }

    const filter: any = {
      instituteId,
      phoneNumber: { $regex: `${normalizedPhone}$` },
      // 🚫 Exclude leads that are already linked to an application
      $or: [
        { applicationId: { $exists: false } },
        { applicationId: null },
        { applicationId: "" },
      ],
    };

    if (user.role === "user") filter.createdBy = user.id;

    const rawLeads = await Lead.find(filter)
      .sort({ createdAt: 1 })
      .populate({ path: "creator", select: "firstname lastname" })
      .lean();

    const data = rawLeads.map((l: any) => ({
      leadId: l.leadId,
      leadName: l.candidateName || "",
      phoneNumber: l.phoneNumber || "",
      status: l.status || "",
      leadGivenBy:
        l.creator && (l.creator.firstname || l.creator.lastname)
          ? `${l.creator.firstname || ""} ${l.creator.lastname || ""}`.trim()
          : "",
      leadCreatedAt: l.createdAt,
    }));

    return res.status(200).json({ success: true, count: data.length, data });
  } catch (error: any) {
    console.error("getLeadsByPhoneSimple failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to match leads",
    });
  }
};

export const verifyFacebookWebhook = (
  req: Request,
  res: Response
) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
};





export const receiveFacebookWebhook = async (req: Request, res: Response) => {
  try {
    const changes = (req.body.entry || []).flatMap((e: any) => e.changes || []);

    for (const change of changes) {
      if (change.field !== "leadgen") continue;

      const fbLeadId = change.value.leadgen_id;
      const tag = `Facebook lead ${fbLeadId}`;

      if (await Lead.exists({ "followups.description": tag })) continue;

      const { data } = await axios.get(
        `https://graph.facebook.com/v25.0/${fbLeadId}`,
        { params: { access_token: FB_PAGE_ACCESS_TOKEN } }
      );

      const field = (name: string) =>
        data.field_data?.find((f: any) => f.name === name)?.values?.[0] || "";

      const rawPhone = field("phone_number");
      const phoneNumber = rawPhone.replace(/\D/g, "").slice(-10) || rawPhone;
      const duplicate = await Lead.exists({ instituteId: FB_INSTITUTE_ID, phoneNumber });
      const now = new Date();

      await Lead.create({
        instituteId: FB_INSTITUTE_ID,
        candidateName: field("full_name"),
        phoneNumber,
        email: field("email"),
        city: field("city"),
        leadSource: "online",
        medium: "Facebook",
        status: "New",
        communication: "Online",
        followUpDate: now,
        description: tag,
        followups: [
          { status: "New", calltaken: "Facebook", communication: "Online", followUpDate: now, description: tag },
        ],
        isduplicate: !!duplicate,
        duplicateReason: duplicate
          ? "A lead with this phone number already exists in our Software."
          : null,
      } as any);

      console.log("Facebook lead saved:", fbLeadId);
    }

    return res.sendStatus(200);
  } catch (error: any) {
    console.error("Facebook Lead Error:", error.response?.data || error.message);
    return res.sendStatus(500);
  }
};


export const listLeads = async (req: AuthRequest, res: Response) => {
  try {
    const {
      page = 1,
      limit = 10,
      instituteId,
      status,
      candidateName,
      communication,
      startDate,
      endDate,
      userId,
      phoneNumber, // ✅ added
      leadId,      // ✅ added
      country, state, city,
      isduplicate,
      medium,
      leadSource,
    } = req.query;

    const user = req.user;

    if (!user) return res.status(401).json({ message: 'Not authorized' })



    if (user.role !== "superadmin") {

      const permissionDoc = await Permission.findOne({
        instituteId: user.instituteId,
        userId: user.id,
      });

      const summerCampPermission = permissionDoc?.permissions.find(
        (p: any) => p.moduleName === "Lead Manager"
      );

      if (!summerCampPermission?.view) {
        return res.status(403).json({
          message: "You have no permission to view this data",
        });
      }
    }


    let filter: any = {};

    // 🔹 Role-based filters
    if (user.role === "superadmin") {
      if (instituteId) filter.instituteId = instituteId;
    } else if (user.role === "admin") {
      filter.instituteId = user.instituteId;
      if (user.departments && user.departments.length > 0) {
        filter.programId = { $in: user.departments };
      }
    } else if (user.role === "user") {
      filter = {
        instituteId: user.instituteId,
        createdBy: user.id
      };
    }

    // 🔹 Optional filters
    if (leadSource) filter.leadSource = leadSource;
    if (medium) filter.medium = medium;
    if (status) filter.status = status;
    if (country) filter.country = country;
    if (state) filter.state = state;
    if (city) {
      if (Array.isArray(city)) {
        filter.city = { $in: city };
      } else {
        filter.city = city;
      }
    }

    if (communication) filter.communication = communication;
    if (candidateName) filter.candidateName = { $regex: candidateName, $options: "i" };
    if (userId && user.role !== "user") {
      filter.createdBy = userId;
    }

    // 🔹 Phone number search
    if (phoneNumber) {
      filter.phoneNumber = { $regex: phoneNumber, $options: "i" };
    }

    // 🔹 Lead ID search
    if (leadId) {
      filter.leadId = { $regex: leadId, $options: "i" };
    }
    if (req.query.program) {
      if (Array.isArray(req.query.program)) {
        filter.programId = { $in: req.query.program };
      } else {
        filter.programId = req.query.program;
      }
    }

    // 🔹 Duplicate filter
    if (isduplicate === "true") {
      filter.isduplicate = true;
    } else if (isduplicate === "false") {
      filter.isduplicate = false;
    }

    // 🔹 Date range filter (createdAt between startDate and endDate)
    if (startDate || endDate) {
      const dateFilter: any = {};

      if (startDate) {
        dateFilter.$gte = moment(startDate as string).tz("Asia/Kolkata").startOf("day").toDate();
      }

      if (endDate) {
        dateFilter.$lte = moment(endDate as string).tz("Asia/Kolkata").endOf("day").toDate();
      }

      filter.createdAt = dateFilter;
    }

    const options = {
      page: Number(page),
      limit: Number(limit),
      sort: { createdAt: -1 },
      populate: [
        { path: "creator", select: "firstname lastname instituteId role" },
        { path: "institute", select: "name" },
        { path: "application", select: "_id" },
      ],
    };

    const result = await Lead.paginate(filter, options);
    const statusMatch: any = {};

    // 🔹 Role-based filters (same as your filter)
    if (user.role === "superadmin") {
      if (instituteId) statusMatch.instituteId = instituteId;
    } else if (user.role === "admin") {
      statusMatch.instituteId = user.instituteId;
    } else if (user.role === "user") {
      statusMatch.instituteId = user.instituteId;
      statusMatch.createdBy = user.id;
    }

    // 🔹 Date filter
    if (startDate || endDate) {
      const dateFilter: any = {};

      if (startDate) {
        dateFilter.$gte = moment(startDate as string).tz("Asia/Kolkata").startOf("day").toDate();
      }

      if (endDate) {
        dateFilter.$lte = moment(endDate as string).tz("Asia/Kolkata").endOf("day").toDate();
      }

      statusMatch.createdAt = dateFilter;
    }

    const statusCounts = await Lead.aggregate([
      { $match: statusMatch },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 }
        }
      }
    ]);
    const settings = await Settings.findOne({ instituteId: filter.instituteId });

    const mediumFilter = { ...filter };

    delete mediumFilter.medium;

    const mediumsources = await Lead.distinct(
      "medium",
      mediumFilter
    );

    let courses = settings?.courses || [];

    if (user.departments && user.departments.length > 0) {
      courses = courses.filter((course: any) =>
        user.departments.includes(course.courseId)
      );
    }

    res.json({
      ...result,
      statusCounts,
      courses,
      mediumsources
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};


export const getMediumSources = async (req: AuthRequest, res: Response) => {
  try {
    const { instituteId } = req.query;
    const user = req.user;

    if (!user) return res.status(401).json({ message: "Not authorized" });

    let filter: any = {
      // 🔥 skip empty / null mediums
      medium: { $nin: [null, "", undefined] },
    };

    // 🔹 Role-based filter
    if (user.role === "superadmin") {
      if (instituteId) filter.instituteId = instituteId;
    } else if (user.role === "admin") {
      filter.instituteId = user.instituteId;
    } else if (user.role === "user") {
      filter.instituteId = user.instituteId;
      filter.createdBy = user.id;
    }

    // 🔥 Just get unique medium values
    const mediumsources = await Lead.distinct("medium", filter);

    return res.status(200).json({
      success: true,
      total: mediumsources.length,
      mediumsources,
    });

  } catch (error: any) {
    return res.status(500).json({ message: error.message });
  }
};

export const listOnlyFollowups = async (req: AuthRequest, res: Response) => {
  try {
    const {
      startDate,
      endDate,
      instituteId,
      status,
      candidateName,
      phoneNumber,
      calltaken,
      userId,
      leadId,
      communication,
      page = 1,
      limit = 20
    } = req.query;

    const user = req.user;

    const currentuser = await User.findById(req.user?.id).lean();

    const pageNum = parseInt(page as string, 10);
    const limitNum = parseInt(limit as string, 10);
    const skip = (pageNum - 1) * limitNum;

    let match: any = {};

    // 🔹 Role-based filter
    if (user.role === "superadmin") {
      if (instituteId) match.instituteId = instituteId;
    } else if (user.role === "admin") {
      match.instituteId = user.instituteId;
    } else {
      match.instituteId = user.instituteId;
    }

    // 🔥 Only leads having followups
    match["followups.0"] = { $exists: true };

    // 🔹 Additional filters on lead fields
    if (candidateName) {
      match.candidateName = { $regex: candidateName, $options: "i" };
    }

    if (phoneNumber) {
      match.phoneNumber = { $regex: phoneNumber, $options: "i" };
    }

    if (leadId) {
      match.leadId = { $regex: leadId, $options: "i" };
    }

    const pipeline: any[] = [
      { $match: match },

      // 🔥 split followups array
      { $unwind: "$followups" }
    ];

    // 🔹 Filter on followup fields
    const followupMatch: any = {};

    if (status) {
      followupMatch["followups.status"] = status;
    }

    if (communication) {
      followupMatch["followups.communication"] = communication;
    }


    if (userId) {
      followupMatch["followups.createdBy"] = new mongoose.Types.ObjectId(userId as string);
    } else if (
      (user.role === "admin" && currentuser?.tempAdminAccess) ||
      user.role === "user"
    ) {
      followupMatch["followups.createdBy"] = new mongoose.Types.ObjectId(user.id);
    }


    if (calltaken) {
      followupMatch["followups.calltaken"] = { $regex: calltaken, $options: "i" };
    }

    if (Object.keys(followupMatch).length > 0) {
      pipeline.push({
        $match: followupMatch
      });
    }

    // 🔹 Date filter (on followUpDate)
    if (startDate || endDate) {
      const dateFilter: any = {};

      if (startDate) {
        dateFilter.$gte = moment(startDate as string).tz("Asia/Kolkata").startOf("day").toDate();
      }

      if (endDate) {
        dateFilter.$lte = moment(endDate as string).tz("Asia/Kolkata").endOf("day").toDate();
      }

      pipeline.push({
        $match: {
          "followups.createdAt": dateFilter
        }
      });
    }

    // 🔥 JOIN institute collection
    pipeline.push({
      $lookup: {
        from: "institutions",
        localField: "instituteId",
        foreignField: "instituteId",
        as: "institute"
      }
    });

    pipeline.push({
      $unwind: {
        path: "$institute",
        preserveNullAndEmptyArrays: true
      }
    });

    // 🔥 JOIN user collection for creator details
    pipeline.push({
      $lookup: {
        from: "users",
        localField: "followups.createdBy",
        foreignField: "_id",
        as: "creator"
      }
    });

    pipeline.push({
      $unwind: {
        path: "$creator",
        preserveNullAndEmptyArrays: true
      }
    });

    // 🔥 Final shape (followup + lead + institute + creator)
    pipeline.push({
      $project: {
        // Followup fields
        _id: "$followups._id",
        status: "$followups.status",
        communication: "$followups.communication",
        followUpDate: "$followups.followUpDate",
        calltaken: {
          $concat: ["$creator.firstname", " ", "$creator.lastname"]
        },
        description: "$followups.description",
        createdBy: "$followups.createdBy",
        createdAt: "$followups.createdAt",
        updatedAt: "$followups.updatedAt",

        // Lead fields
        leadId: 1,
        candidateName: 1,
        instituteId: 1,
        program: 1,
        phoneNumber: 1,
        counsellorName: "$followups.calltaken",

        // Institute name
        instituteName: "$institute.name",

        // Creator details
        creator: {
          firstname: "$creator.firstname",
          lastname: "$creator.lastname"
        }
      }
    });

    // 🔹 Sorting
    pipeline.push({
      $sort: { followUpDate: -1, createdAt: -1 }
    });

    // 🔹 Pagination using facet
    pipeline.push({
      $facet: {
        metadata: [{ $count: "total" }],
        data: [
          { $skip: skip },
          { $limit: limitNum }
        ]
      }
    });

    const result = await Lead.aggregate(pipeline);

    const metadata = result[0]?.metadata || [];
    const data = result[0]?.data || [];
    const total = metadata[0]?.total || 0;

    res.json({
      data,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
        hasNextPage: pageNum * limitNum < total,
        hasPrevPage: pageNum > 1
      }
    });

  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
export const exportFollowups = async (req: AuthRequest, res: Response) => {
  try {
    const {
      startDate,
      endDate,
      instituteId,
      status,
      candidateName,
      phoneNumber,
      calltaken,
      userId,
      leadId,
      communication
    } = req.query;

    const user = req.user;

    const currentuser = await User.findById(user?.id).lean();

    let match: any = {};

    // 🔹 Role-based filter
    if (user.role === "superadmin") {
      if (instituteId) match.instituteId = instituteId;
    } else {
      match.instituteId = user.instituteId;
    }

    // 🔥 Only leads having followups
    match["followups.0"] = { $exists: true };

    // 🔹 Lead filters
    if (candidateName) {
      match.candidateName = { $regex: candidateName, $options: "i" };
    }

    if (phoneNumber) {
      match.phoneNumber = { $regex: phoneNumber, $options: "i" };
    }

    if (leadId) {
      match.leadId = { $regex: leadId, $options: "i" };
    }

    const pipeline: any[] = [
      { $match: match },
      { $unwind: "$followups" }
    ];

    // 🔹 Followup filters
    const followupMatch: any = {};

    if (status) {
      followupMatch["followups.status"] = status;
    }

    if (communication) {
      followupMatch["followups.communication"] = communication;
    }

    if (userId) {
      followupMatch["followups.createdBy"] = new mongoose.Types.ObjectId(userId as string);
    } else if (
      (user.role === "admin" && currentuser?.tempAdminAccess) ||
      user.role === "user"
    ) {
      followupMatch["followups.createdBy"] = new mongoose.Types.ObjectId(user.id);
    }

    if (calltaken) {
      followupMatch["followups.calltaken"] = { $regex: calltaken, $options: "i" };
    }

    if (Object.keys(followupMatch).length > 0) {
      pipeline.push({ $match: followupMatch });
    }

    // 🔹 Date filter
    if (startDate || endDate) {
      const dateFilter: any = {};

      if (startDate) {
        dateFilter.$gte = moment(startDate as string).tz("Asia/Kolkata").startOf("day").toDate();
      }

      if (endDate) {
        dateFilter.$lte = moment(endDate as string).tz("Asia/Kolkata").endOf("day").toDate();
      }

      pipeline.push({
        $match: {
          "followups.createdAt": dateFilter
        }
      });
    }

    // 🔥 Lookup institute
    pipeline.push({
      $lookup: {
        from: "institutions",
        localField: "instituteId",
        foreignField: "instituteId",
        as: "institute"
      }
    });

    pipeline.push({
      $unwind: {
        path: "$institute",
        preserveNullAndEmptyArrays: true
      }
    });

    // 🔥 Lookup creator
    pipeline.push({
      $lookup: {
        from: "users",
        localField: "followups.createdBy",
        foreignField: "_id",
        as: "creator"
      }
    });

    pipeline.push({
      $unwind: {
        path: "$creator",
        preserveNullAndEmptyArrays: true
      }
    });

    // 🔥 Final projection
    pipeline.push({
      $project: {
        _id: "$followups._id",
        status: "$followups.status",
        communication: "$followups.communication",
        followUpDate: "$followups.followUpDate",
        calltaken: {
          $concat: ["$creator.firstname", " ", "$creator.lastname"]
        },
        description: "$followups.description",
        createdAt: "$followups.createdAt",
        counsellorName: "$followups.calltaken",
        leadId: 1,
        candidateName: 1,
        phoneNumber: 1,
        program: 1,

        instituteName: "$institute.name",

      }
    });

    // 🔹 Sorting (important for export)
    pipeline.push({
      $sort: { followUpDate: -1, createdAt: -1 }
    });

    // 🚀 Execute
    const data = await Lead.aggregate(pipeline);

    res.json({
      total: data.length,
      data
    });

  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};


export const getPhoneMatchedLeads = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const instituteId = "INS-DHJMFQ6G";

    const leads = await Lead.find({ instituteId }).lean();
    const applications = await Application.find({ instituteId }).lean();

    const normalizePhone = (phone: unknown): string =>
      String(phone ?? "").replace(/\D/g, "").slice(-10);

    // Pull the phone out of wherever it lives on the application
    const getApplicationPhone = (app: any): string => {
      // 1. Direct fields (if your schema ever adds them)
      const direct =
        app.phoneNumber ??
        app.mobileNumber ??
        app.contactNumber;
      if (direct) return String(direct);

      // 2. Search every section in personalDetails for a "Contact Number" style field
      const sections = Array.isArray(app.personalDetails)
        ? app.personalDetails
        : [];

      for (const section of sections) {
        const fields = section?.fields || {};

        // Prefer exact "Contact Number"
        if (fields["Contact Number"]) return String(fields["Contact Number"]);

        // Fallback: any key containing "contact number" / "mobile" / "phone"
        for (const key of Object.keys(fields)) {
          const k = key.toLowerCase();
          if (
            k.includes("contact number") ||
            k.includes("mobile number") ||
            k.includes("phone number")
          ) {
            const v = fields[key];
            if (v) return String(v);
          }
        }
      }

      return "";
    };

    const result = leads
      .map((lead: any) => {
        const leadPhone = normalizePhone(lead.phoneNumber);
        if (!leadPhone) return null;

        const matchedApplication = applications.find((app: any) => {
          const appPhone = normalizePhone(getApplicationPhone(app));
          return appPhone && appPhone === leadPhone;
        });

        if (!matchedApplication) return null;

        return {
          leadId: lead._id,
          leadName: lead.candidateName,   // your Lead schema uses candidateName, not name
          applicationId: matchedApplication.applicationId,
          applicationName: matchedApplication.applicantName,
          phoneNumber: lead.phoneNumber,
          phoneMatched: true,
        };
      })
      .filter(Boolean);

    return res.status(200).json({
      success: true,
      instituteId,
      count: result.length,
      data: result,
    });
  } catch (error) {
    console.error("Error matching lead phone numbers:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to match lead phone numbers",
    });
  }
};


export const exportLeads = async (req: AuthRequest, res: Response) => {
  try {
    const {
      instituteId,
      status,
      candidateName,
      communication,
      startDate,
      endDate,
      userId,
      phoneNumber,
      leadId,
      country,
      state,
      city,
      isduplicate,
      leadSource,
      medium
    } = req.query;

    const user = req.user;

    let filter: any = {};

    // 🔹 Role-based filters
    if (user.role === "superadmin") {
      if (instituteId) filter.instituteId = instituteId;
    } else if (user.role === "admin") {
      filter.instituteId = user.instituteId;
      if (user.departments && user.departments.length > 0) {
        filter.programId = { $in: user.departments };
      }
    } else if (user.role === "user") {
      filter = {
        instituteId: user.instituteId,
        createdBy: user.id

      };
    }

    // 🔹 Optional filters
    if (leadSource) filter.leadSource = leadSource;
    if (medium) filter.medium = medium;
    if (status) filter.status = status;
    if (country) filter.country = country;
    if (state) filter.state = state;
    if (city) {
      if (Array.isArray(city)) {
        filter.city = { $in: city };
      } else {
        filter.city = city;
      }
    }

    if (communication) filter.communication = communication;
    if (candidateName) filter.candidateName = { $regex: candidateName, $options: "i" };
    if (userId && user.role !== "user") {
      filter.createdBy = userId;
    }

    // 🔹 Phone number search
    if (phoneNumber) {
      filter.phoneNumber = { $regex: phoneNumber, $options: "i" };
    }

    // 🔹 Lead ID search
    if (leadId) {
      filter.leadId = { $regex: leadId, $options: "i" };
    }
    if (req.query.program) {
      if (Array.isArray(req.query.program)) {
        filter.programId = { $in: req.query.program };
      } else {
        filter.programId = req.query.program;
      }
    }

    if (isduplicate === "true") {
      filter.isduplicate = true;
    } else if (isduplicate === "false") {
      filter.isduplicate = false;
    }

    // 🔹 Date range filter (createdAt between startDate and endDate)
    if (startDate || endDate) {
      const dateFilter: any = {};

      if (startDate) {
        dateFilter.$gte = moment(startDate as string).tz("Asia/Kolkata").startOf("day").toDate();
      }

      if (endDate) {
        dateFilter.$lte = moment(endDate as string).tz("Asia/Kolkata").endOf("day").toDate();
      }

      filter.createdAt = dateFilter;
    }

    // 📦 Get ALL leads without pagination
    const leads = await Lead.find(filter)
      .sort({ createdAt: -1 })
      .populate([
        { path: "creator", select: "firstname lastname instituteId role" },
        { path: "institute", select: "name" },
        { path: "application", select: "_id" },
      ]);

    res.status(200).json({
      success: true,
      message: 'Leads exported successfully',
      data: leads,
      totalCount: leads.length
    });

  } catch (error: any) {
    console.error('Error exporting leads:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
export const markAsNonDuplicate = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const updatedLead = await Lead.findByIdAndUpdate(
      id,
      {
        $set: {
          isduplicate: false,
          duplicateReason: "",
        },
      },
      { new: true }
    );

    if (!updatedLead) {
      return res.status(404).json({ message: "Lead not found" });
    }

    res.status(200).json({
      message: "Lead marked as non-duplicate successfully",
      data: updatedLead,
    });

  } catch (error: any) {
    res.status(500).json({
      message: error.message || "Something went wrong",
    });
  }
};

export const getLead = async (req: Request, res: Response) => {
  try {
    const lead = await Lead.findById(req.params.id)
      .populate('creator', 'firstname lastname instituteId role');

    if (!lead) return res.status(404).json({ message: 'Not found' });
    res.json(lead);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};


export const updateLead = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const {
      status,
      communication,
      followUpDate,
      description,
      phoneNumber,
      followups,
      medium,
      isduplicate: _ignore1,
      duplicateReason: _ignore2,
      programId,
      ...rest
    } = req.body;


    const finalFollowUpDate =
      followUpDate && followUpDate.trim() !== ""
        ? new Date(followUpDate)
        : new Date();

    const lead = await Lead.findById(id);

    if (!lead) {
      return res.status(404).json({ message: "Not found" });
    }

    const oldPhone = lead.phoneNumber;

    let isduplicate = false;
    let duplicateReason = "";

    // ===============================
    // 🔥 STEP 1: Handle NEW phone group
    // ===============================
    if (phoneNumber && phoneNumber !== oldPhone) {

      const sameNewPhoneLeads = await Lead.find({
        phoneNumber,
        _id: { $ne: id },
      }).sort({ createdAt: 1 });

      if (sameNewPhoneLeads.length > 0) {
        isduplicate = true;
        duplicateReason =
          "A lead with this phone number already exists in our Software. Please review before follow-up.";
      }
    } else {
      // If phone not changed, keep existing duplicate status
      isduplicate = lead.isduplicate;
      duplicateReason = lead.duplicateReason || "";
    }


    let programUpdate: any = {};

    if (programId) {
      const instituteId = rest.instituteId || lead.instituteId;

      const settings = await Settings.findOne({ instituteId });

      const selectedCourse = settings?.courses?.find(
        (course: any) => course.courseId === programId
      );

      if (!selectedCourse) {
        return res.status(400).json({ message: "Invalid programId" });
      }

      programUpdate = {
        programId: selectedCourse.courseId,
        program: selectedCourse.name,
      };
    }

    // ===============================
    // 🔹 Normalize date
    // ===============================
    const oldDate = lead.followUpDate
      ? new Date(lead.followUpDate).toISOString().split("T")[0]
      : "";

    const newDate = finalFollowUpDate
      ? new Date(finalFollowUpDate).toISOString().split("T")[0]
      : "";

    const oldMedium = lead.medium ?? "";
    const newMedium = medium !== undefined ? (medium ?? "") : oldMedium;
    const isMediumChanged = medium !== undefined && newMedium !== oldMedium;

    const isFollowUpChanged =
      status !== lead.status ||
      communication !== lead.communication ||
      description !== lead.description ||
      isMediumChanged ||
      newDate !== oldDate;

    // ===============================
    // ✅ Build Update Query
    // ===============================
    const updateQuery: any = {
      $set: {
        ...(phoneNumber !== undefined && { phoneNumber }),
        ...(status !== undefined && { status }),
        ...(communication !== undefined && { communication }),
        followUpDate: finalFollowUpDate,
        ...(description !== undefined && { description }),
        ...(medium !== undefined && { medium }),
        isduplicate,
        duplicateReason,
        ...rest,
        ...programUpdate,
      },
    };

    if (isFollowUpChanged) {
      const user = await User.findById(req.user?.id).lean();
      const calltaken = (
        rest.counsellorName ||
        `${user?.firstname || ""} ${user?.lastname || ""}`
      ).trim();

      updateQuery.$push = {
        followups: {
          status,
          communication,
          followUpDate: finalFollowUpDate,
          calltaken,

          description,
          createdBy: req.user?.id,
          ...(isMediumChanged && { medium: newMedium }),
        },
      };
    }

    const updatedLead = await Lead.findByIdAndUpdate(
      id,
      updateQuery,
      { new: true }
    );

    // ===============================
    // 🔥 STEP 2: Recalculate OLD phone group
    // ===============================
    if (phoneNumber && phoneNumber !== oldPhone) {

      const remainingOldPhoneLeads = await Lead.find({
        phoneNumber: oldPhone,
      }).sort({ createdAt: 1 });

      if (remainingOldPhoneLeads.length > 0) {

        const originalLead = remainingOldPhoneLeads[0];

        await Lead.findByIdAndUpdate(originalLead._id, {
          isduplicate: false,
          duplicateReason: "",
        });

        const duplicateIds = remainingOldPhoneLeads
          .slice(1)
          .map(l => l._id);

        if (duplicateIds.length > 0) {
          await Lead.updateMany(
            { _id: { $in: duplicateIds } },
            {
              isduplicate: true,
              duplicateReason:
                "A lead with this phone number already exists in our Software. Please review before follow-up.",
            }
          );
        }
      }
    }

    // ===============================
    // 🔁 Sync Application & Student
    // ===============================
    if (updatedLead?.applicationId) {
      const application = await Application.findOneAndUpdate(
        { applicationId: updatedLead.applicationId },
        { interactions: updatedLead.status },
        { new: true }
      );

      if (application?.studentId) {
        await Student.findOneAndUpdate(
          { studentId: application.studentId },
          { interactions: application.interactions },
          { new: true }
        );
      }
    }

    res.json(updatedLead);

  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};




export const deleteLead = async (req: AuthRequest, res: Response) => {
  try {
    const lead = await Lead.findByIdAndDelete(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Not found' });

    if (lead.leadId) {
      await Other.findOneAndUpdate(
        { leadId: req.params.id },   // ✅ fixed syntax
        { $unset: { leadId: "" } }   // ✅ removes the field
      );
    }

    res.json({ message: 'deleted' });

  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
