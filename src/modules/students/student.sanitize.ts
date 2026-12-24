import Joi from "joi";

export const studentSchema = Joi.object({
  firstname: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .required()
    .messages({
      "string.empty": "First name is required",
      "string.min": "First name must be at least 2 characters",
      "string.max": "First name cannot exceed 50 characters",
    }),

  lastname: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .required()
    .messages({
      "string.empty": "Last name is required",
      "string.min": "Last name must be at least 2 characters",
      "string.max": "Last name cannot exceed 50 characters",
    }),

  email: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .required()
    .messages({
      "string.empty": "Email is required",
      "string.email": "Invalid email format",
    }),

  mobileNo: Joi.string()
    .trim()
    .pattern(/^[0-9]{10}$/)
    .required()
    .messages({
      "string.empty": "Mobile number is required",
      "string.pattern.base": "Mobile number must be 10 digits",
    }),
  captchaInput: Joi.string()
    .trim()
    .required()
    .messages({
      "string.empty": "Captcha is required",
    }),
  instituteId: Joi.string()
    .trim()
    .required()
    .messages({
      "string.empty": "Institute ID is required",
    }),
  country: Joi.string()
    .trim()
    .required()
    .messages({
      "string.empty": "Country is required",
    }),

  state: Joi.string()
    .trim()
    .required()
    .messages({
      "string.empty": "State is required",
    }),

  city: Joi.string()
    .trim()
    .required()
    .messages({
      "string.empty": "City is required",
    }),

  status: Joi.string()
    .valid("active", "inactive")
    .default("active"),
});

// Admin edit of a signed-up student's registration details
export const registrationUpdateSchema = Joi.object({
  firstname: Joi.string().trim().min(2).max(50).required().messages({
    "string.empty": "First name is required",
    "string.min": "First name must be at least 2 characters",
  }),
  // single-letter initials are allowed here
  lastname: Joi.string().trim().max(50).allow("").default(""),
  email: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .required()
    .messages({
      "string.empty": "Email is required",
      "string.email": "Invalid email format",
    }),
  mobileNo: Joi.string()
    .trim()
    .pattern(/^[0-9]{10}$/)
    .required()
    .messages({
      "string.empty": "Mobile number is required",
      "string.pattern.base": "Mobile number must be 10 digits",
    }),
  country: Joi.string().trim().allow("").default(""),
  state: Joi.string().trim().allow("").default(""),
  city: Joi.string().trim().allow("").default(""),
});
