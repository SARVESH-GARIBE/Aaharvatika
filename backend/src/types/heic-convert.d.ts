/**
 * Types for `heic-convert` (used by modules/expenses/receipt-image.ts), kept here so the production build does not
 * depend on how the host installs `@types/heic-convert`. Same shape as that package for the one call we make:
 * a HEIC buffer in, JPEG or PNG bytes out. Quality is between 0 and 1.
 */
declare module "heic-convert" {
  interface ConversionOptions {
    /** The HEIC file bytes. */
    buffer: Uint8Array;
    format: "JPEG" | "PNG";
    /** JPEG compression quality, 0 to 1 (default 0.92). */
    quality?: number;
  }
  interface Convertible {
    convert(): Promise<Uint8Array>;
  }
  function convert(image: ConversionOptions): Promise<Uint8Array>;
  namespace convert {
    /** Every image in a multi-image HEIC file. */
    function all(image: ConversionOptions): Promise<Convertible[]>;
  }
  export = convert;
}
