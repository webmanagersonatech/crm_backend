import { Request, Response } from 'express';
import User from './auth.model';
import LoginHistory from '../login-histroy/model';
import jwt, { Secret, SignOptions } from 'jsonwebtoken';
import dotenv from 'dotenv';
import Joi from 'joi';
import { RegisterDTO } from './auth.types';
import CryptoJS from "crypto-js";
import bcrypt from "bcryptjs";
import Permission from '../permissions/model';
import crypto from "crypto";
import moment from "moment-timezone";

dotenv.config();
const SECRET_KEY = "sonacassecretkey@2025";
export interface AuthRequest extends Request {
  user?: any;
}

const generateToken = (payload: object): string => {
  const secret: Secret = process.env.JWT_SECRET || 'secret';
  const options: SignOptions = {
    expiresIn: (process.env.JWT_EXPIRES || '7d') as jwt.SignOptions['expiresIn'],
  };
  return jwt.sign(payload, secret, options);
};

const generateApiKey = () => {
  return crypto.randomBytes(32).toString("hex");
};

export const register = async (req: Request, res: Response) => {
  try {
    const schema = Joi.object({
      firstname: Joi.string().required(),
      lastname: Joi.string().required(),
      username: Joi.string().alphanum().min(3).max(30).required(),
      email: Joi.string().email().required(),
      userType: Joi.string().when('role', {
        is: Joi.valid('user',),
        then: Joi.string().required(),
        otherwise: Joi.optional().allow(''),
      }),
      password: Joi.string().min(6).required(),
      departments: Joi.array()
        .items(Joi.string())
        .when('role', {
          is: 'department_user',
          then: Joi.array().min(1).required(),
          otherwise: Joi.optional(),
        }),
      mobileNo: Joi.string()
        .pattern(/^[0-9]{10,15}$/)
        .required()
        .messages({
          'string.pattern.base':
            'Mobile number must contain only digits (10–15 characters).',
        }),

      designation: Joi.string().required(),
      role: Joi.string()
        .valid('superadmin', 'admin', 'user', 'department_user')
        .default('user'),
      instituteId: Joi.string().required(),
      status: Joi.string().valid('active', 'inactive').default('inactive'),

      // ✅ Accept permissions
      permissions: Joi.array()
        .items(
          Joi.object({
            moduleName: Joi.string().required().messages({
              "any.required": "Module name is required",
            }),
            view: Joi.boolean().default(false),
            create: Joi.boolean().default(false),
            edit: Joi.boolean().default(false),
            delete: Joi.boolean().default(false),
            filter: Joi.boolean().default(false),
            download: Joi.boolean().default(false),
          })
        )
        .optional(),
    });

    const { error, value } = schema.validate(req.body);
    if (error) return res.status(400).json({ message: error.message });

    const existing = await User.findOne({ email: value.email });
    if (existing)
      return res.status(400).json({ message: 'Email already exists' });
    const existingUsername = await User.findOne({ username: value.username });
    if (existingUsername)
      return res.status(400).json({ message: 'Username already exists' });

    const existingphone = await User.findOne({ mobileNo: value.mobileNo });
    if (existingphone)
      return res.status(400).json({ message: 'Mobile number already exists' });

    if (value.userType === "third_party") {
      value.apiKey = generateApiKey();
      value.status = "active";
    }

    // ✅ REMOVE permissions before saving user
    const { permissions, ...userData } = value;


    const user = await User.create(userData as RegisterDTO);

    // ✅ Save permissions separately
    if (permissions && permissions.length > 0) {
      await Permission.create({
        userId: user._id,
        instituteId: value.instituteId,
        role: value.role,
        permissions,
      });
    }

    res.status(201).json({
      message: 'User registered successfully',
      id: user._id,
      name: `${user.firstname} ${user.lastname}`,
      email: user.email,
      role: user.role,
      status: user.status,
    });
  } catch (err: any) {
    console.error('Register error:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

export const toggleTempAdminAccess = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Only superadmin can grant admin access
    if (req.user.role !== "superadmin") {
      return res.status(403).json({
        status: false,
        message: "Only superadmin can grant admin access.",
      });
    }

    const user = await User.findById(id);

    if (!user) {
      return res.status(404).json({
        status: false,
        message: "User not found",
      });
    }

    // Prevent modifying superadmin
    if (user.role === "superadmin") {
      return res.status(400).json({
        status: false,
        message: "Cannot modify superadmin",
      });
    }

    // Toggle
    const newTempAdmin = !user.tempAdminAccess;

    user.tempAdminAccess = newTempAdmin;

    // If enabled → role becomes admin
    if (newTempAdmin) {
      user.role = "admin";
    } else {
      user.role = "user";
    }
    user.tokenVersion += 1;

    await user.save();

    return res.status(200).json({
      status: true,
      message: newTempAdmin
        ? "Temporary admin access granted"
        : "Temporary admin access removed",
      user,
    });

  } catch (err: any) {
    console.error("Temp Admin Toggle Error:", err);
    return res.status(500).json({
      status: false,
      message: err.message || "Server error",
    });
  }
};

export const getTempAdminAccess = async (req: AuthRequest, res: Response) => {
  try {
    const user = await User.findById(req.user.id)
      .select("tempAdminAccess role");

    if (!user) {
      return res.status(404).json({
        status: false,
        message: "User not found"
      });
    }

    let permissionsData: string[] = [];

    if (user.role !== "superadmin") {
      const permissions = await Permission.findOne({ userId: user._id });

      if (permissions?.permissions) {
        permissionsData = permissions.permissions
          .filter((perm: any) => perm.view === true)
          .map((perm: any) => perm.moduleName);
      }
    }

    return res.json({
      status: true,
      tempAdminAccess: user.tempAdminAccess,
      role: user.role,
      permissions: permissionsData
    });

  } catch (err: any) {
    console.error("Temp Access Fetch Error:", err);
    return res.status(500).json({
      status: false,
      message: "Server error"
    });
  }
};

export const login = async (req: Request, res: Response) => {
  try {
    // ---------------- Validate Input ----------------
    const schema = Joi.object({
      email: Joi.string().email().required(),
      password: Joi.string().required(),
    });
    const { error, value } = schema.validate(req.body);
    if (error) return res.status(400).json({ message: error.message });

    // ---------------- Find User ----------------
    const user = await User.findOne({ email: value.email });
    if (!user) return res.status(400).json({ message: "Invalid credentials" });

    let decryptedPassword;

    try {
      const bytes = CryptoJS.AES.decrypt(value.password, SECRET_KEY);
      decryptedPassword = bytes.toString(CryptoJS.enc.Utf8);
    } catch {
      return res.status(400).json({ message: "Invalid password encryption" });
    }

    const isMatch = await user.comparePassword(decryptedPassword);
    if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

    if (user.status === "inactive") {
      return res
        .status(403)
        .json({ message: "Your account is inactive. Please contact your administrator." });
    }

    // ---------------- Update last login timestamp ----------------
    const updatedUser = await User.findByIdAndUpdate(
      user._id,
      { $set: { lastLoginTimeDate: new Date() } },
      { new: true }
    );

    // ---------------- Generate JWT ----------------

    const tokenPayload: any = {
      id: user._id,
      role: user.role,
      email: user.email,
      instituteId: user.instituteId,
      tokenVersion: user.tokenVersion,
    };

    if (user.userType === "department_user") {
      tokenPayload.departments = user.departments || [];
    }
    const token = generateToken(tokenPayload);

    // ---------------- Create/Update Login History ----------------
    if (user.role !== "superadmin") {
      // Get start and end of today
      const startOfDay = moment().tz("Asia/Kolkata").startOf("day").toDate();
      const endOfDay = moment().tz("Asia/Kolkata").endOf("day").toDate();

      // Find today's history
      const todayHistory = await LoginHistory.findOne({
        userId: user._id,
        instituteId: user.instituteId,
        lastLoginTime: { $gte: startOfDay, $lte: endOfDay },
      });

      if (todayHistory) {
        // Update lastLoginTime if already exists today
        todayHistory.lastLoginTime = new Date();
        await todayHistory.save();
      } else {
        // Create new history for today
        await LoginHistory.create({
          instituteId: user.instituteId,
          userId: user._id,
          role: user.role,
          lastLoginTime: new Date(),
        });
      }
    }

    // ---------------- Response ----------------
    res.json({
      message: "Login successful",
      user: {
        id: updatedUser?._id,
        firstname: updatedUser?.firstname,
        lastname: updatedUser?.lastname,
        email: updatedUser?.email,
        role: updatedUser?.role,
      },
      token,
    });
  } catch (err: any) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Server error" });
  }
};


export const listUsers = async (req: AuthRequest, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const search = (req.query.search as string) || "";
    const status = (req.query.status as string) || "all";
    const roleFilter = (req.query.role as string) || "all";
    const instituteId = (req.query.instituteId as string) || "all";

    const query: any = {};

    const userRole = req.user.role;

    // 🔹 Access Control
    if (userRole === "superadmin") {
      query.role = { $ne: "superadmin" };
    } else if (userRole === "admin") {
      query.instituteId = req.user.instituteId;
      query.role = "user";
    } else {
      return res.status(403).json({
        status: false,
        message: "You are not authorized to view this data.",
      });
    }

    // 🔹 Search Filter
    if (search.trim()) {
      query.$or = [
        { firstname: { $regex: search, $options: "i" } },
        { lastname: { $regex: search, $options: "i" } },
        { username: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
      ];
    }

    // 🔹 Status Filter
    if (status !== "all") {
      query.status = status;
    }

    // 🔹 Role Filter
    if (roleFilter !== "all") {
      query.role = roleFilter;
    }

    // 🔹 Institute Filter (for superadmin view)
    if (userRole === "superadmin" && instituteId !== "all") {
      query.instituteId = instituteId;
    }

    // 🔹 Pagination
    const users = await (User as any).paginate(query, {
      page,
      limit,
      sort: { createdAt: -1 },
      select: "-password",
      populate: [
        { path: "institute", select: "name" },
      ],

    });

    return res.status(200).json({
      status: true,
      users,
    });
  } catch (err: any) {
    console.error("List Users Error:", err);
    return res.status(500).json({
      status: false,
      message: err.message || "Server error",
    });
  }
};

export const listallUsers = async (req: AuthRequest, res: Response) => {
  try {
    const query: any = {};
    const userRole = req.user.role;
    if (userRole === "superadmin") {
      const requestedInstituteId = req.query.instituteId;

      // If superadmin selects specific institute
      if (requestedInstituteId && requestedInstituteId !== "all") {
        query.instituteId = requestedInstituteId;
      }

      // Superadmin can view all (except superadmin)
      query.role = { $ne: "superadmin" };
      query.status = "active";
    } else if (userRole === "admin") {
      query.instituteId = req.user.instituteId;
      query.role = "user";
    } else {
      // Unauthorized => return empty array
      return res.json([]);
    }

    const users = await User.find(query)
      .select("firstname lastname _id role") // only name + _id
      .sort({ createdAt: -1 });

    return res.json(users);

  } catch (error) {
    return res.json([]);
  }
};



export const updateUser = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    if (req.user.role !== "superadmin") {
      return res.status(403).json({
        status: false,
        message: "Only superadmin can edit users.",
      });
    }

    const schema = Joi.object({
      firstname: Joi.string(),
      lastname: Joi.string(),
      username: Joi.string().alphanum().min(3).max(30),
      email: Joi.string().email(),
      mobileNo: Joi.string()
        .pattern(/^[0-9]{10,15}$/)
        .messages({
          "string.pattern.base": "Mobile number must contain only digits (10–15 characters).",
        }),
      designation: Joi.string().allow(""),
      role: Joi.string().valid("superadmin", "admin", "user"),
      status: Joi.string().valid("active", "inactive"),
      instituteId: Joi.string(),
    });

    const { error, value } = schema.validate(req.body);
    if (error) return res.status(400).json({ message: error.message });


    const user = await User.findByIdAndUpdate(id, { $set: value }, { new: true }).select("-password");

    if (!user) {
      return res.status(404).json({ status: false, message: "User not found." });
    }

    return res.status(200).json({
      status: true,
      message: "User updated successfully.",
      user,
    });
  } catch (err: any) {
    console.error("Update User Error:", err);
    return res.status(500).json({ status: false, message: err.message || "Server error" });
  }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;


    if (req.user.role !== "superadmin") {
      return res.status(403).json({
        status: false,
        message: "Only superadmin can delete users.",
      });
    }

    const deleted = await User.findByIdAndDelete(id);

    if (!deleted) {
      return res.status(404).json({ status: false, message: "User not found." });
    }

    return res.status(200).json({
      status: true,
      message: "User deleted successfully.",
    });
  } catch (err: any) {
    console.error("Delete User Error:", err);
    return res.status(500).json({ status: false, message: err.message || "Server error" });
  }
};


export const changePassword = async (req: any, res: Response) => {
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
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const user = await User.findById(userId);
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
    await User.findByIdAndUpdate(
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

export const changePasswordwithotpverfiedperson = async (req: any, res: Response) => {
  try {
    // ----------------- Validate -----------------
    const schema = Joi.object({
      email: Joi.string().email().required(),
      newPassword: Joi.string().required(),
      confirmPassword: Joi.string().required(),
    });

    const { error, value } = schema.validate(req.body);
    if (error)
      return res.status(400).json({ message: error.details[0].message });

    const { email, newPassword, confirmPassword } = value;

    // ----------------- Find User -----------------
    const user = await User.findOne({ email });
    if (!user)
      return res.status(404).json({ message: "User not found" });

    // ----------------- Decrypt Passwords -----------------
    let decryptedNewPassword = CryptoJS.AES.decrypt(newPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);
    let decryptedConfirmPassword = CryptoJS.AES.decrypt(confirmPassword, SECRET_KEY).toString(CryptoJS.enc.Utf8);

    if (!decryptedNewPassword || !decryptedConfirmPassword) {
      return res.status(400).json({ message: "Invalid password encryption" });
    }

    // ----------------- Match Check -----------------
    if (decryptedNewPassword !== decryptedConfirmPassword) {
      return res.status(400).json({
        message: "New password and confirm password do not match",
      });
    }

    // ----------------- HASH Manually (because update used) -----------------
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(decryptedNewPassword, salt);

    // ----------------- UPDATE (NO SAVE USED) -----------------
    await User.findOneAndUpdate(
      { email },
      { password: hashedPassword },
      { new: true }
    );

    return res.status(200).json({
      message: "Password changed successfully!",
    });

  } catch (err) {
    console.error("Change Password Error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

