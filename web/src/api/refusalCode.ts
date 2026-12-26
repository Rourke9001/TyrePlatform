import type registry from "../../../api/internal/httpapi/refusal_codes.json";

type Registry = Omit<typeof registry, "_comment">;

export type RefusalCode = {
  [Code in keyof Registry]: Registry[Code] extends { httpStatus: number } ? Code : never;
}[keyof Registry];
