// Gar Seller Assistant: the Windows program (no-Node branch). It shows the app (the ui folder) in Microsoft
// Edge WebView2, which is built into Windows 10 and 11. The app logic (ui/core.js, built from lib/) runs
// inside the window too; this program gives it what a web page can't do on its own:
//   - files and folders: the HostFs object below (writes only inside the data folder)
//   - internet requests: "fetch" messages, only to mnm-db.com, the Monsters and Memories wiki and the Anthropic API
//   - clipboard, notifications, file and folder dialogs, opening links in the browser
// There is no web server and no open port. Built with the C# compiler that ships with Windows (.NET Framework
// 4.8); see tools/build-host.mjs. C# 5 only: no string interpolation, no ?. operator.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Gar Seller Assistant")]
[assembly: AssemblyProduct("Gar Seller Assistant")]
[assembly: AssemblyDescription("Auction helper for Monsters & Memories")]
[assembly: AssemblyCompany("Gar Seller Assistant")]
[assembly: AssemblyCopyright("Fan-made tool for Monsters & Memories")]
[assembly: ComVisible(false)]
// Modern .NET defaults (TLS 1.2+ for the internet requests).
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]

namespace GarSellerAssistant
{
    static class Program
    {
        public static string AppDir;   // ui, seed, package.json, WebView2 DLLs
        public static string ExeDir;
        public static string DllDir;   // WebView2 DLLs: the app folder (release) or the build folder (development)
        static Mutex single;

        [STAThread]
        static int Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            // Never close silently: any problem shows a message.
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) => ShowProblem(e.Exception, false);
            AppDomain.CurrentDomain.UnhandledException += (s, e) => ShowProblem(e.ExceptionObject as Exception, true);

            ExeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string env = Environment.GetEnvironmentVariable("GSA_APPDIR");
            AppDir = !string.IsNullOrEmpty(env) ? Path.GetFullPath(env) : Path.Combine(ExeDir, "app");
            DllDir = File.Exists(Path.Combine(AppDir, "WebView2Loader.dll")) ? AppDir : Path.Combine(ExeDir, "app");
            if (!File.Exists(Path.Combine(DllDir, "Microsoft.Web.WebView2.Core.dll")))
            {
                // Usually: the .exe was opened straight from the zip, so Windows copied only the .exe to a temporary folder.
                MessageBox.Show("Gar Seller Assistant can't find its \"app\" folder.\n\nIf you opened GarSellerAssistant.exe straight from the zip file, extract the zip first (right-click it, then Extract All...). Then open GarSellerAssistant.exe from the extracted GarSellerAssistant folder, and keep the \"app\" folder next to it.",
                    "Gar Seller Assistant", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 1;
            }

            bool created;
            // GSA_INSTANCE (testing only) lets a test copy run next to a normal one.
            single = new Mutex(true, "Local\\GarSellerAssistant.SingleInstance" + (Environment.GetEnvironmentVariable("GSA_INSTANCE") ?? ""), out created);
            if (!created) { Native.ShowOtherInstance(); return 0; }

            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            // The WebView2 DLLs live in the app folder, not next to the .exe. UnsafeLoadFrom: files from a downloaded
            // zip carry Windows' "downloaded from the internet" mark, and plain LoadFrom refuses to load those.
            AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
            {
                string name = new AssemblyName(e.Name).Name;
                string p = Path.Combine(DllDir, name + ".dll");
                return File.Exists(p) ? Assembly.UnsafeLoadFrom(p) : null;
            };
            try { Run(); }
            catch (Exception ex) { ShowProblem(ex, true); return 1; }
            GC.KeepAlive(single);
            return 0;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Run() { Application.Run(new MainForm()); }

        static void ShowProblem(Exception ex, bool fatal)
        {
            var inner = ex;
            while (inner != null && inner.InnerException != null) inner = inner.InnerException;
            string msg = inner != null ? inner.Message : "Unknown error";
            try
            {
                MessageBox.Show((fatal ? "Gar Seller Assistant couldn't start or had to stop." : "Gar Seller Assistant hit a problem.") + "\n\n" + msg +
                    "\n\nYour lists and sales are safe in the data folder. If this keeps happening, try extracting the zip again into a folder you own (for example Documents), then open GarSellerAssistant.exe from there.",
                    "Gar Seller Assistant", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            catch { }
        }

        /// Portable: keep data in a "data" folder next to the .exe. Fall back to the user profile if that folder is read-only.
        public static string PickDataDir()
        {
            string env = Environment.GetEnvironmentVariable("GSA_DATA");
            if (!string.IsNullOrEmpty(env)) return Path.GetFullPath(env);
            string portable = Path.Combine(ExeDir, "data");
            try
            {
                Directory.CreateDirectory(portable);
                string probe = Path.Combine(portable, ".write-test");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return portable;
            }
            catch
            {
                return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Gar Seller Assistant", "data");
            }
        }
    }

    /// Files and folders for the app logic in the window (see web/shim-fs.js). Every method runs synchronously.
    /// Reading is allowed anywhere (the game's log folder can be anywhere); writing only inside the data folder.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class HostFs
    {
        readonly string appDir, dataDir;
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        public HostFs(string appDir, string dataDir)
        {
            this.appDir = Path.GetFullPath(appDir);
            this.dataDir = Path.GetFullPath(dataDir).TrimEnd('\\');
        }

        public string Env()
        {
            return json.Serialize(new Dictionary<string, object> {
                { "appDir", appDir }, { "dataDir", dataDir },
                { "home", Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) } });
        }

        public bool Exists(string p) { return File.Exists(p) || Directory.Exists(p); }

        public void MkDir(string p) { Directory.CreateDirectory(Writable(p)); }

        public string ReadText(string p)
        {
            // Share access: the game may be writing its log file at the same moment.
            using (var fs = new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var r = new StreamReader(fs, Encoding.UTF8, true))
                return r.ReadToEnd();
        }

        public void WriteText(string p, string text) { File.WriteAllText(Writable(p), text ?? "", new UTF8Encoding(false)); }

        public void Move(string from, string to)
        {
            Writable(from);
            Writable(to);
            if (!File.Exists(to)) { File.Move(from, to); return; }
            try { File.Replace(from, to, null, true); }
            catch (IOException) { File.Copy(from, to, true); File.Delete(from); }
        }

        public void Copy(string from, string to) { File.Copy(from, Writable(to), true); }

        public string Stat(string p)
        {
            if (File.Exists(p)) return json.Serialize(Entry(new FileInfo(p)));
            if (Directory.Exists(p)) return json.Serialize(Entry(new DirectoryInfo(p)));
            throw new FileNotFoundException("Not found", p);
        }

        public string ListDir(string p)
        {
            var di = new DirectoryInfo(p);
            if (!di.Exists) throw new DirectoryNotFoundException("Folder not found: " + p);
            var list = new List<object>();
            foreach (var e in di.EnumerateFileSystemInfos()) list.Add(Entry(e));
            return json.Serialize(list);
        }

        static Dictionary<string, object> Entry(FileSystemInfo e)
        {
            bool dir = (e.Attributes & FileAttributes.Directory) != 0;
            return new Dictionary<string, object> {
                { "name", e.Name }, { "dir", dir },
                { "mtimeMs", Math.Round((e.LastWriteTimeUtc - Epoch).TotalMilliseconds) },
                { "size", dir ? 0L : ((FileInfo)e).Length } };
        }

        string Writable(string p)
        {
            string full = Path.GetFullPath(p);
            if (string.Equals(full, dataDir, StringComparison.OrdinalIgnoreCase) || full.StartsWith(dataDir + "\\", StringComparison.OrdinalIgnoreCase)) return full;
            throw new UnauthorizedAccessException("Gar Seller Assistant only writes inside its data folder (" + full + ").");
        }
    }

    class MainForm : Form
    {
        const string Host = "gar-seller.example";
        const string Origin = "https://" + Host + "/";
        // The only sites the app talks to.
        static readonly HashSet<string> AllowedHosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "mnm-db.com", "www.mnm-db.com", "monstersandmemories.wiki", "www.monstersandmemories.wiki", "api.anthropic.com" };
        static readonly HttpClient http = new HttpClient(new HttpClientHandler { AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate }) { Timeout = TimeSpan.FromMinutes(5) };

        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        readonly string dataDir = Program.PickDataDir();
        readonly Icon appIcon;
        NotifyIcon tray;
        bool closing, stopped;

        public MainForm()
        {
            Text = "Gar Seller Assistant";
            BackColor = Color.FromArgb(0x12, 0x0e, 0x0a);
            StartPosition = FormStartPosition.CenterScreen;
            try { appIcon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); Icon = appIcon; } catch { }
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = BackColor;
            Controls.Add(web);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // Sizes are in device pixels (per-monitor DPI aware): scale the window size and keep it on screen.
            float k = Native.DpiOf(Handle) / 96f;
            Rectangle wa = Screen.FromHandle(Handle).WorkingArea;
            MinimumSize = new Size(Math.Min((int)(1024 * k), wa.Width), Math.Min((int)(680 * k), wa.Height));
            Size = new Size(Math.Min((int)(1380 * k), wa.Width), Math.Min((int)(920 * k), wa.Height));
            Location = new Point(wa.Left + (wa.Width - Width) / 2, wa.Top + (wa.Height - Height) / 2);
        }

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            try
            {
                Directory.CreateDirectory(dataDir);
                CoreWebView2Environment.SetLoaderDllFolderPath(Program.DllDir);
                string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Gar Seller Assistant", "WebView2");
                string testProfile = Environment.GetEnvironmentVariable("GSA_PROFILE");   // testing only: a separate WebView2 profile
                if (!string.IsNullOrEmpty(testProfile)) profile = Path.GetFullPath(testProfile);
                var env = await CoreWebView2Environment.CreateAsync(null, profile, new CoreWebView2EnvironmentOptions());
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (MessageBox.Show(this,
                    "Gar Seller Assistant needs the Microsoft Edge WebView2 Runtime. It is built into Windows 11 and comes with Windows Update on Windows 10, but it is missing on this PC.\n\nClick OK to open Microsoft's free download page. Install the \"Evergreen Bootstrapper\", then start Gar Seller Assistant again.",
                    "Gar Seller Assistant", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) == DialogResult.OK)
                    OpenUrl("https://developer.microsoft.com/microsoft-edge/webview2/");
                Close();
                return;
            }
            catch (Exception ex)
            {
                Fail("The window could not start: " + ex.Message);
                return;
            }

            var cw = web.CoreWebView2;
            var st = cw.Settings;
            bool dev = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("GSA_DEVTOOLS"));
            st.AreDevToolsEnabled = dev;
            st.AreBrowserAcceleratorKeysEnabled = dev;   // no F5 / Ctrl+F / Ctrl+P; copy and paste still work
            st.IsStatusBarEnabled = false;
            st.IsZoomControlEnabled = false;
            st.IsPasswordAutosaveEnabled = false;
            st.IsGeneralAutofillEnabled = false;
            st.IsBuiltInErrorPageEnabled = false;
            st.AreHostObjectsAllowed = true;
            cw.SetVirtualHostNameToFolderMapping(Host, Path.Combine(Program.AppDir, "ui"), CoreWebView2HostResourceAccessKind.Deny);
            cw.AddHostObjectToScript("gsafs", new HostFs(Program.AppDir, dataDir));

            // The window only ever shows the app's own page (which is what can reach the file object above).
            // Links to websites open in the normal browser instead.
            cw.NavigationStarting += (s, a) =>
            {
                if (a.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) return;
                a.Cancel = true;
                OpenUrl(a.Uri);
            };
            cw.FrameNavigationStarting += (s, a) => { if (!a.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) a.Cancel = true; };
            cw.NewWindowRequested += (s, a) => { a.Handled = true; OpenUrl(a.Uri); };
            // Right-click menu: only the text editing items (cut, copy, paste, ...).
            cw.ContextMenuRequested += (s, a) =>
            {
                var keep = new HashSet<string> { "undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "emoji" };
                var items = a.MenuItems;
                for (int i = items.Count - 1; i >= 0; i--)
                    if (!keep.Contains(items[i].Name)) items.RemoveAt(i);
                while (items.Count > 0 && items[0].Kind == CoreWebView2ContextMenuItemKind.Separator) items.RemoveAt(0);
                while (items.Count > 0 && items[items.Count - 1].Kind == CoreWebView2ContextMenuItemKind.Separator) items.RemoveAt(items.Count - 1);
                if (items.Count == 0) a.Handled = true;
            };
            // If the page's process dies, reload it: the app logic starts again from the saved data.
            cw.ProcessFailed += (s, a) =>
            {
                if (closing) return;
                if (a.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited || a.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                    try { cw.Reload(); } catch { }
            };
            cw.DocumentTitleChanged += (s, a) => { if (!string.IsNullOrEmpty(cw.DocumentTitle)) Text = cw.DocumentTitle; };
            cw.WebMessageReceived += OnWebMessage;
            cw.Navigate(Origin + "index.html");
        }

        // ---------- messages from the window (see ui/bridge.js) ----------
        void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!e.Source.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) return;
            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson); }
            catch { return; }
            object id = m.ContainsKey("id") ? m["id"] : null;
            string type = Str(m, "type");
            try
            {
                switch (type)
                {
                    case "fetch":
                        Fetch(id, m);
                        return;
                    case "copy":
                        string text = Str(m, "text");
                        if (text.Length == 0) Clipboard.Clear();
                        else Clipboard.SetDataObject(text, true, 10, 50);
                        Reply(id, true);
                        return;
                    case "notify":
                        Notify(Str(m, "title"), Str(m, "body"));
                        Reply(id, true);
                        return;
                    case "saveBackup":
                        using (var d = new SaveFileDialog())
                        {
                            d.Title = "Save a backup";
                            d.Filter = "Backup (*.json)|*.json";
                            d.InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                            d.FileName = "gar-seller-backup-" + DateTime.Now.ToString("yyyy-MM-dd") + ".json";
                            if (d.ShowDialog(this) != DialogResult.OK) { Reply(id, new Dictionary<string, object> { { "saved", false } }); return; }
                            File.WriteAllText(d.FileName, Str(m, "text"), new UTF8Encoding(false));
                            Reply(id, new Dictionary<string, object> { { "saved", true }, { "filePath", d.FileName } });
                        }
                        return;
                    case "openBackup":
                        using (var d = new OpenFileDialog())
                        {
                            d.Title = "Choose a backup to restore";
                            d.Filter = "Backup (*.json)|*.json";
                            if (d.ShowDialog(this) != DialogResult.OK) { Reply(id, null); return; }
                            Reply(id, File.ReadAllText(d.FileName, Encoding.UTF8));
                        }
                        return;
                    case "pickFolder":
                        Reply(id, Native.PickFolder(Handle, "Find the Monsters and Memories folder", Str(m, "start")));
                        return;
                    case "openData":
                        Directory.CreateDirectory(dataDir);
                        Process.Start("explorer.exe", "\"" + dataDir + "\"");
                        Reply(id, true);
                        return;
                    case "openExternal":
                        OpenUrl(Str(m, "url"));
                        Reply(id, true);
                        return;
                    default:
                        ReplyError(id, "Unknown request: " + type);
                        return;
                }
            }
            catch (Exception ex) { ReplyError(id, ex.Message); }
        }

        /// An internet request for the app logic. Only https, only the allowed sites.
        async void Fetch(object id, Dictionary<string, object> m)
        {
            try
            {
                Uri uri;
                if (!Uri.TryCreate(Str(m, "url"), UriKind.Absolute, out uri) || uri.Scheme != "https" || !AllowedHosts.Contains(uri.Host))
                    throw new Exception("Gar Seller Assistant does not connect to " + Str(m, "url"));
                string method = Str(m, "method");
                var req = new HttpRequestMessage(new HttpMethod(method.Length > 0 ? method : "GET"), uri);
                object bodyObj;
                if (m.TryGetValue("body", out bodyObj) && bodyObj != null && method != "GET" && method != "HEAD")
                    req.Content = new StringContent(Convert.ToString(bodyObj), Encoding.UTF8);
                object hObj;
                if (m.TryGetValue("headers", out hObj) && hObj is Dictionary<string, object>)
                {
                    foreach (var kv in (Dictionary<string, object>)hObj)
                    {
                        string v = Convert.ToString(kv.Value);
                        if (req.Headers.TryAddWithoutValidation(kv.Key, v)) continue;
                        if (req.Content != null) { req.Content.Headers.Remove(kv.Key); req.Content.Headers.TryAddWithoutValidation(kv.Key, v); }
                    }
                }
                using (var res = await http.SendAsync(req))
                {
                    string body = await res.Content.ReadAsStringAsync();
                    var headers = new Dictionary<string, object>();
                    foreach (var h in res.Headers) headers[h.Key.ToLowerInvariant()] = string.Join(", ", h.Value);
                    foreach (var h in res.Content.Headers) headers[h.Key.ToLowerInvariant()] = string.Join(", ", h.Value);
                    headers.Remove("content-encoding");   // already decompressed
                    headers.Remove("content-length");
                    Reply(id, new Dictionary<string, object> { { "status", (int)res.StatusCode }, { "statusText", res.ReasonPhrase ?? "" }, { "headers", headers }, { "body", body } });
                }
            }
            catch (Exception ex)
            {
                var inner = ex;
                while (inner.InnerException != null) inner = inner.InnerException;
                ReplyError(id, inner is TaskCanceledException ? "The request timed out." : inner.Message);
            }
        }

        static string Str(Dictionary<string, object> m, string k)
        {
            object v;
            return m.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : "";
        }

        void Reply(object id, object result)
        {
            if (web.CoreWebView2 == null || closing && stopped) return;
            web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new Dictionary<string, object> { { "id", id }, { "result", result } }));
        }

        void ReplyError(object id, string message)
        {
            if (web.CoreWebView2 == null || closing && stopped) return;
            web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new Dictionary<string, object> { { "id", id }, { "error", message } }));
        }

        void Notify(string title, string body)
        {
            if (tray == null)
            {
                tray = new NotifyIcon { Icon = appIcon ?? SystemIcons.Application, Text = "Gar Seller Assistant", Visible = true };
                EventHandler show = (s, a) => { if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal; Activate(); };
                tray.Click += show;
                tray.BalloonTipClicked += show;
            }
            tray.ShowBalloonTip(8000, title.Length > 0 ? title : "Gar Seller Assistant", body.Length > 0 ? body : " ", ToolTipIcon.None);
            if (!ContainsFocus) Native.Flash(Handle);
        }

        static void OpenUrl(string url)
        {
            if (url != null && url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith(Origin, StringComparison.OrdinalIgnoreCase))
                try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }

        void Fail(string message)
        {
            if (closing) return;
            MessageBox.Show(this, message + "\n\nYour lists and sales are safe in the data folder. Please start Gar Seller Assistant again.",
                "Gar Seller Assistant", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }

        protected override async void OnFormClosing(FormClosingEventArgs e)
        {
            // First, let the app logic save (its writes are batched a moment), then close for real.
            if (!stopped && web.CoreWebView2 != null)
            {
                e.Cancel = true;
                stopped = true;
                closing = true;
                try { await Task.WhenAny(web.CoreWebView2.ExecuteScriptAsync("window.__gsaStop && window.__gsaStop()"), Task.Delay(3000)); } catch { }
                BeginInvoke(new Action(Close));
                return;
            }
            closing = true;
            if (tray != null) { tray.Visible = false; tray.Dispose(); tray = null; }
            base.OnFormClosing(e);
        }
    }

    static class Native
    {
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FLASHWINFO fi);
        [StructLayout(LayoutKind.Sequential)]
        struct FLASHWINFO { public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout; }

        public static int DpiOf(IntPtr h)
        {
            try { uint d = GetDpiForWindow(h); return d > 0 ? (int)d : 96; } catch { return 96; }
        }

        public static void Flash(IntPtr h)
        {
            var fi = new FLASHWINFO { hwnd = h, dwFlags = 3 | 12, uCount = uint.MaxValue, dwTimeout = 0 };  // all, until focused
            fi.cbSize = (uint)Marshal.SizeOf(fi);
            FlashWindowEx(ref fi);
        }

        public static void ShowOtherInstance()
        {
            var me = Process.GetCurrentProcess();
            foreach (var p in Process.GetProcessesByName(me.ProcessName))
            {
                if (p.Id == me.Id || p.MainWindowHandle == IntPtr.Zero) continue;
                if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9);
                SetForegroundWindow(p.MainWindowHandle);
                return;
            }
        }

        // ---------- modern folder picker (IFileOpenDialog with FOS_PICKFOLDERS) ----------
        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogCo { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint c, IntPtr specs);
            void SetFileTypeIndex(uint i);
            void GetFileTypeIndex(out uint i);
            void Advise(IntPtr sink, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint fos);
            void GetOptions(out uint fos);
            void SetDefaultFolder(IShellItem si);
            void SetFolder(IShellItem si);
            void GetFolder(out IShellItem si);
            void GetCurrentSelection(out IShellItem si);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem si);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
            void GetParent(out IShellItem si);
            void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem si);

        public static string PickFolder(IntPtr owner, string title, string start)
        {
            var dlg = (IFileDialog)new FileOpenDialogCo();
            try
            {
                uint fos;
                dlg.GetOptions(out fos);
                dlg.SetOptions(fos | 0x20 | 0x40 | 0x8);   // pick folders, file system only, don't change the working folder
                dlg.SetTitle(title);
                if (!string.IsNullOrEmpty(start) && Directory.Exists(start))
                {
                    try
                    {
                        Guid iid = typeof(IShellItem).GUID;
                        IShellItem si;
                        SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out si);
                        dlg.SetFolder(si);
                    }
                    catch { }
                }
                if (dlg.Show(owner) != 0) return null;   // cancelled
                IShellItem res;
                dlg.GetResult(out res);
                string path;
                res.GetDisplayName(0x80058000, out path);   // SIGDN_FILESYSPATH
                return path;
            }
            finally { Marshal.ReleaseComObject(dlg); }
        }
    }
}
