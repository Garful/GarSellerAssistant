// The window's link to GarSellerAssistant.exe for files and folders: a WebView2 host object whose
// methods run synchronously, so the app logic in lib/ can keep using fs-style calls unchanged.
export const H = () => {
  const h = globalThis.chrome?.webview?.hostObjects?.sync?.gsafs;
  if (!h) throw new Error('Gar Seller Assistant must be started from GarSellerAssistant.exe.');
  return h;
};

let env;
/** Folders from the exe: { appDir, dataDir, home }. */
export const hostEnv = () => (env ||= JSON.parse(H().Env()));
