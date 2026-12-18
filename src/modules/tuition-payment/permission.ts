import { Response, NextFunction } from "express";
import Permission from "../permissions/model";
import { AuthRequest } from "../../middlewares/auth";

/**
 * Permission module name used for the Tuition Fee page.
 * Must match the moduleName in the Permissions screen.
 */
export const TUITION_MODULE = "Tuition Fee";

export type TuitionAction =
  | "view"
  | "create"
  | "edit"
  | "delete"
  | "filter"
  | "download";

/**
 * Resolve the caller's flags for the Tuition Fee module.
 *  - superadmin / admin : full access (admin is limited to own institute elsewhere)
 *  - everyone else      : flags from their Permission document
 */
export const getTuitionPermissions = async (
  user: any
): Promise<Record<TuitionAction, boolean>> => {
  const none = {
    view: false,
    create: false,
    edit: false,
    delete: false,
    filter: false,
    download: false,
  };
  if (!user) return none;

  if (user.role === "superadmin" || user.role === "admin") {
    return {
      view: true,
      create: true,
      edit: true,
      delete: true,
      filter: true,
      download: true,
    };
  }

  const doc: any = await Permission.findOne({
    instituteId: user.instituteId,
    userId: user.id,
  }).lean();

  const perm = doc?.permissions?.find(
    (p: any) => p.moduleName === TUITION_MODULE
  );
  if (!perm) return none;

  return {
    view: !!perm.view,
    create: !!perm.create,
    edit: !!perm.edit,
    delete: !!perm.delete,
    filter: !!perm.filter,
    download: !!perm.download,
  };
};

/** Express middleware: allow the request only if the user holds `action`. */
export const requireTuitionPermission =
  (action: TuitionAction) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }
      const perms = await getTuitionPermissions(req.user);
      if (!perms[action]) {
        return res.status(403).json({
          success: false,
          message: `You have no permission to ${action} tuition fees`,
        });
      }
      return next();
    } catch (err: any) {
      console.error("requireTuitionPermission error:", err);
      return res
        .status(500)
        .json({ success: false, message: "Permission check failed" });
    }
  };
