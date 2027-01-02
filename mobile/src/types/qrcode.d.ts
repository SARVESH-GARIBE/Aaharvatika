/** Only the matrix builder is used: it is plain JavaScript, with no canvas or Node APIs. */
declare module "qrcode/lib/core/qrcode" {
  export function create(text: string, options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" }): { modules: { size: number; data: ArrayLike<number> } };
}
