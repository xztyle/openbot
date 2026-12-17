// The pure-JS core of the `qrcode` package (MIT). The package's own types describe only its Node entry,
// which draws to a canvas or a stream; the phone draws the modules itself with react-native-svg.
declare module "qrcode/lib/core/qrcode" {
  export function create(
    text: string,
    options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" },
  ): { modules: { size: number; get(row: number, column: number): number } };
}
