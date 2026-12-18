/// fc-web's wasm as base64 text (scripts/core-module.mjs writes it; Metro
/// resolves the name, metro.config.js). The glue's types are the web client's
/// (services/web/src/client/wasm.d.ts).
declare module 'fc-web-bytes' {
  const wasm: string
  export default wasm
}
