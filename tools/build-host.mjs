// Compiles GarSellerAssistant.exe (host/GarSellerAssistant.cs) with the C# compiler that ships with Windows
// (.NET Framework 4.8), and copies the WebView2 DLLs next to the app files.
// (No-Node branch: the exe also gives the app logic in the window file access and internet requests.)
// Usage: node tools/build-host.mjs [outDir] [appDir]
//   outDir: where the .exe goes (default build/dev)
//   appDir: where the WebView2 DLLs go (default: outDir/app)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildHost(outDir = path.join(root, 'build', 'dev'), appDir = path.join(outDir, 'app')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const win = process.env.SystemRoot || 'C:/Windows';
  const csc = path.join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const fx = path.join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  if (!fs.existsSync(csc)) throw new Error(`C# compiler not found: ${csc}`);
  const vendor = path.join(root, 'host', 'vendor');
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });

  // "0.4.0" -> 0.4.0.0; letter branch "0.4.0-a" -> 0.4.0.1 (a=1, b=2, ...)
  const [nums, letter] = pkg.version.split('-');
  const n = (nums + '.0.0').split('.').slice(0, 3);
  const v = [...n, letter ? letter.charCodeAt(0) - 96 : 0].join('.');
  const verFile = path.join(outDir, 'Version.g.cs');
  fs.writeFileSync(verFile, `[assembly: System.Reflection.AssemblyVersion("${v}")]\n[assembly: System.Reflection.AssemblyFileVersion("${v}")]\n[assembly: System.Reflection.AssemblyInformationalVersion("${pkg.version}")]\n`);

  const exe = path.join(outDir, 'GarSellerAssistant.exe');
  execFileSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/platform:x64',
      '/optimize+',
      `/out:${exe}`,
      `/win32icon:${path.join(root, 'build', 'icon.ico')}`,
      `/win32manifest:${path.join(root, 'host', 'app.manifest')}`,
      `/r:${path.join(vendor, 'Microsoft.Web.WebView2.Core.dll')}`,
      `/r:${path.join(vendor, 'Microsoft.Web.WebView2.WinForms.dll')}`,
      `/r:${path.join(fx, 'System.Web.Extensions.dll')}`,
      '/r:System.Net.Http.dll',
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
      path.join(root, 'host', 'GarSellerAssistant.cs'),
      verFile,
    ],
    { stdio: 'inherit' },
  );
  fs.rmSync(verFile);
  for (const f of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll']) fs.copyFileSync(path.join(vendor, f), path.join(appDir, f));
  return exe;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exe = buildHost(process.argv[2] && path.resolve(process.argv[2]), process.argv[3] && path.resolve(process.argv[3]));
  console.log(`Built ${exe}`);
}
