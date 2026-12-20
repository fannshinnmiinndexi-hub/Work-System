// Work's desktop helper for computer use (work/electron/computer.cjs). Work starts it and talks to
// it in JSON lines over stdin and stdout: { "id", "cmd", ... } in, { "id", "result" } or
// { "id", "error" } out, one request at a time; { "event": "user", ... } goes out on its own when
// the user takes the mouse or keyboard back during an agent's control. It holds no rules of its
// own: Work decides which apps an agent may see and use, and passes them in; the helper checks
// them again at the moment of each input. Per-monitor DPI aware, so every coordinate is a physical
// pixel. C# 5 for the .NET Framework 4.x compiler that ships with Windows.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

internal static class WorkDesktop
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue, RecursionLimit = 64 };
    private static readonly Color Cover = Color.FromArgb(0x8a, 0x8a, 0x8a);
    private static readonly Color CoverEdge = Color.FromArgb(0x6e, 0x6e, 0x6e);

    // ---------- Win32 ----------

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct MONITORINFOEX
    {
        public int cbSize;
        public RECT rcMonitor, rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
    }

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr data);
    private delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data);

    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] private static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint key, out byte alpha, out uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc callback, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
    [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int DwmGetWindowAttributeInt(IntPtr hwnd, int attribute, out int value, int size);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOPMOST = 0x8, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000,
        WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x08000000;
    private const uint GW_OWNER = 4, PW_RENDERFULLCONTENT = 2, LWA_ALPHA = 2;
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;

    private static StreamWriter output;
    private static readonly object OutputLock = new object();

    // Replies from the main thread and events from the input watcher share stdout.
    private static void Send(Dictionary<string, object> message)
    {
        string line = Json.Serialize(message);
        lock (OutputLock) output.WriteLine(line);
    }

    private static void Main()
    {
        // Before any window, GDI or UI Automation call: physical pixels everywhere.
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDpiAwareness(2); }
        catch (EntryPointNotFoundException) { try { SetProcessDpiAwareness(2); } catch (Exception) { } }
        var utf8 = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        output = new StreamWriter(Console.OpenStandardOutput(), utf8);
        output.AutoFlush = true;
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line.Trim().Length == 0) continue;
            object id = null;
            var reply = new Dictionary<string, object>();
            try
            {
                var request = Json.Deserialize<Dictionary<string, object>>(line);
                if (request == null) throw new ArgumentException("Not a request.");
                request.TryGetValue("id", out id);
                began = false;
                sent = 0;
                reply["result"] = Run(request);
            }
            // She used the mouse or keyboard: what was sent by then, for Work to say.
            catch (OperationCanceledException) { reply["result"] = new Dictionary<string, object> { { "interrupted", true }, { "began", began }, { "typed", sent } }; }
            catch (Exception error) { reply["error"] = Describe(error); }
            reply["id"] = id;
            Send(reply);
        }
        Watch(false, false);
    }

    private static string Describe(Exception error)
    {
        if (error is ElementNotAvailableException) return "The window or control is gone. List the windows or inspect again.";
        if (error is ElementNotEnabledException) return "That control is disabled.";
        if (error is TimeoutException) return "The app didn't answer in time; it may be busy.";
        return error.Message;
    }

    private static object Run(Dictionary<string, object> r)
    {
        string command = Text(r, "cmd");
        switch (command)
        {
            case "ping": return new Dictionary<string, object> { { "version", 1 }, { "pid", Process.GetCurrentProcess().Id } };
            case "displays": return Displays();
            case "windows": return ListWindows();
            case "front": return FrontApp(PolicyOf(r));
            case "capture-window": return CaptureWindow(r);
            case "capture-screen": return CaptureScreen(r);
            case "inspect": return Inspect(r);
            case "styles": return Styles(r);
            case "act": return Act(r);
            case "pointer": return PointerCommand(r);
            case "key": return KeyCommand(r);
            case "type": return TypeCommand(r);
            case "cursor": { POINT at; GetCursorPos(out at); return new Dictionary<string, object> { { "x", at.X }, { "y", at.Y } }; }
            case "watch": return Watch(Flag(r, "on"), Flag(r, "reset"));
            default: throw new ArgumentException("Unknown command: " + command);
        }
    }

    // ---------- request values ----------

    private static string Text(Dictionary<string, object> r, string key)
    {
        object value;
        return r.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : null;
    }

    private static long Number(Dictionary<string, object> r, string key, long fallback)
    {
        object value;
        if (!r.TryGetValue(key, out value) || value == null) return fallback;
        return Convert.ToInt64(Math.Round(Convert.ToDouble(value)));
    }

    private static double Real(Dictionary<string, object> r, string key, double fallback)
    {
        object value;
        return r.TryGetValue(key, out value) && value != null ? Convert.ToDouble(value) : fallback;
    }

    private static bool Flag(Dictionary<string, object> r, string key)
    {
        object value;
        return r.TryGetValue(key, out value) && value is bool && (bool)value;
    }

    private static List<object> Items(Dictionary<string, object> r, string key)
    {
        object value;
        var list = new List<object>();
        if (r.TryGetValue(key, out value) && value is IEnumerable && !(value is string))
            foreach (object item in (IEnumerable)value) list.Add(item);
        return list;
    }

    private static Rectangle? Region(Dictionary<string, object> r, int width, int height)
    {
        var region = Items(r, "region");
        if (region.Count == 0) return null;
        if (region.Count != 4) throw new ArgumentException("region is [x0, y0, x1, y1].");
        int x0 = (int)Math.Floor(Convert.ToDouble(region[0])), y0 = (int)Math.Floor(Convert.ToDouble(region[1]));
        int x1 = (int)Math.Ceiling(Convert.ToDouble(region[2])), y1 = (int)Math.Ceiling(Convert.ToDouble(region[3]));
        x0 = Math.Max(0, Math.Min(x0, width)); x1 = Math.Max(0, Math.Min(x1, width));
        y0 = Math.Max(0, Math.Min(y0, height)); y1 = Math.Max(0, Math.Min(y1, height));
        if (x1 - x0 < 2 || y1 - y0 < 2) throw new ArgumentException("The region is empty or outside the picture.");
        return new Rectangle(x0, y0, x1 - x0, y1 - y0);
    }

    // ---------- displays and windows ----------

    private static object Displays()
    {
        var list = new List<Dictionary<string, object>>();
        MonitorEnumProc callback = (IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data) =>
        {
            var info = new MONITORINFOEX { cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)) };
            if (!GetMonitorInfo(monitor, ref info)) return true;
            uint dpiX = 96, dpiY = 96;
            try { GetDpiForMonitor(monitor, 0, out dpiX, out dpiY); } catch (Exception) { }
            list.Add(new Dictionary<string, object> {
                { "primary", (info.dwFlags & 1) != 0 }, { "device", info.szDevice },
                { "x", info.rcMonitor.Left }, { "y", info.rcMonitor.Top },
                { "width", info.rcMonitor.Right - info.rcMonitor.Left }, { "height", info.rcMonitor.Bottom - info.rcMonitor.Top },
                { "workX", info.rcWork.Left }, { "workY", info.rcWork.Top },
                { "workWidth", info.rcWork.Right - info.rcWork.Left }, { "workHeight", info.rcWork.Bottom - info.rcWork.Top },
                { "dpi", (int)dpiX } });
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, callback, IntPtr.Zero);
        GC.KeepAlive(callback);
        list.Sort((a, b) =>
        {
            if ((bool)a["primary"] != (bool)b["primary"]) return (bool)a["primary"] ? -1 : 1;
            int x = ((int)a["x"]).CompareTo((int)b["x"]);
            return x != 0 ? x : ((int)a["y"]).CompareTo((int)b["y"]);
        });
        return new Dictionary<string, object> { { "displays", list } };
    }

    private sealed class Proc { public string Exe; public string Name; }

    private sealed class Win
    {
        public IntPtr Handle;
        public uint Pid, AppPid;
        public string Exe, App, Title, Class;
        public Rectangle Bounds;
        public bool Minimized, Cloaked, Topmost, Tool, AppWindow, ClickThrough, Invisible, NoActivate;
        public IntPtr Owner;
    }

    private static Proc ProcessOf(uint pid, Dictionary<uint, Proc> cache)
    {
        Proc proc;
        if (cache.TryGetValue(pid, out proc)) return proc;
        proc = new Proc { Exe = "", Name = "" };
        IntPtr handle = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (handle != IntPtr.Zero)
        {
            try
            {
                var name = new StringBuilder(1024);
                uint size = (uint)name.Capacity;
                if (QueryFullProcessImageName(handle, 0, name, ref size)) proc.Exe = name.ToString();
            }
            finally { CloseHandle(handle); }
        }
        if (proc.Exe.Length > 0)
        {
            try
            {
                var version = FileVersionInfo.GetVersionInfo(proc.Exe);
                proc.Name = (version.FileDescription ?? "").Trim();
                if (proc.Name.Length == 0) proc.Name = (version.ProductName ?? "").Trim();
            }
            catch (Exception) { }
            if (proc.Name.Length == 0) proc.Name = Path.GetFileNameWithoutExtension(proc.Exe);
        }
        else proc.Name = "pid " + pid;
        cache[pid] = proc;
        return proc;
    }

    private static string WindowText(IntPtr hwnd)
    {
        var text = new StringBuilder(512);
        GetWindowText(hwnd, text, text.Capacity);
        return text.ToString();
    }

    // The DPI of the display a window is on (Windows draws its border and corners at this DPI).
    private static double MonitorScale(IntPtr hwnd)
    {
        uint x = 96, y = 96;
        try { GetDpiForMonitor(MonitorFromWindow(hwnd, 2), 0, out x, out y); } catch (Exception) { }
        return x / 96.0;
    }

    // How much smaller than the screen the window draws itself: below 1 for an app that isn't
    // DPI aware, which Windows enlarges on screen but PrintWindow returns at its own size.
    private static double DrawScale(IntPtr hwnd)
    {
        uint own = 0;
        try { own = GetDpiForWindow(hwnd); } catch (Exception) { }
        if (own == 0) return 1;
        double ratio = own / 96.0 / MonitorScale(hwnd);
        return ratio > 0.2 && ratio < 0.99 ? ratio : 1;
    }

    private static Rectangle FrameOf(IntPtr hwnd)
    {
        RECT rect;
        if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) != 0 &&
            !GetWindowRect(hwnd, out rect)) return Rectangle.Empty;
        return Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
    }

    // Top-level windows, topmost first (EnumWindows gives the z-order).
    private static List<Win> Windows(Dictionary<uint, Proc> cache)
    {
        var handles = new List<IntPtr>();
        EnumWindowsProc callback = (hwnd, data) => { handles.Add(hwnd); return true; };
        EnumWindows(callback, IntPtr.Zero);
        GC.KeepAlive(callback);
        var list = new List<Win>();
        foreach (IntPtr hwnd in handles)
        {
            if (!IsWindowVisible(hwnd)) continue;
            var w = new Win { Handle = hwnd };
            int cloaked;
            w.Cloaked = DwmGetWindowAttributeInt(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0;
            if (w.Cloaked) continue;
            GetWindowThreadProcessId(hwnd, out w.Pid);
            w.AppPid = w.Pid;
            var cls = new StringBuilder(256);
            GetClassName(hwnd, cls, cls.Capacity);
            w.Class = cls.ToString();
            w.Title = WindowText(hwnd);
            w.Minimized = IsIconic(hwnd);
            w.Bounds = FrameOf(hwnd);
            long ex = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            w.Topmost = (ex & WS_EX_TOPMOST) != 0;
            w.Tool = (ex & WS_EX_TOOLWINDOW) != 0;
            w.AppWindow = (ex & WS_EX_APPWINDOW) != 0;
            w.NoActivate = (ex & WS_EX_NOACTIVATE) != 0;
            w.ClickThrough = (ex & WS_EX_TRANSPARENT) != 0;
            if ((ex & WS_EX_LAYERED) != 0)
            {
                uint key, flags; byte alpha;
                if (GetLayeredWindowAttributes(hwnd, out key, out alpha, out flags) && (flags & LWA_ALPHA) != 0 && alpha == 0) w.Invisible = true;
            }
            w.Owner = GetWindow(hwnd, GW_OWNER);
            var proc = ProcessOf(w.Pid, cache);
            // A Store app's frame belongs to ApplicationFrameHost; the app is its CoreWindow's process.
            if (Path.GetFileName(proc.Exe).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr core = FindWindowEx(hwnd, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
                uint corePid;
                if (core != IntPtr.Zero && GetWindowThreadProcessId(core, out corePid) != 0 && corePid != 0)
                {
                    w.AppPid = corePid;
                    proc = ProcessOf(corePid, cache);
                }
            }
            w.Exe = proc.Exe;
            w.App = proc.Name;
            list.Add(w);
        }
        return list;
    }

    private static object ListWindows()
    {
        var list = new List<Dictionary<string, object>>();
        foreach (var w in Windows(new Dictionary<uint, Proc>()))
        {
            list.Add(new Dictionary<string, object> {
                { "hwnd", w.Handle.ToInt64() }, { "pid", (long)w.Pid }, { "appPid", (long)w.AppPid },
                { "exe", w.Exe }, { "app", w.App }, { "title", w.Title }, { "class", w.Class },
                { "x", w.Bounds.X }, { "y", w.Bounds.Y }, { "width", w.Bounds.Width }, { "height", w.Bounds.Height },
                { "minimized", w.Minimized }, { "topmost", w.Topmost }, { "tool", w.Tool }, { "appWindow", w.AppWindow },
                { "noActivate", w.NoActivate }, { "clickThrough", w.ClickThrough }, { "invisible", w.Invisible },
                { "owner", w.Owner.ToInt64() } });
        }
        return new Dictionary<string, object> { { "windows", list } };
    }

    // ---------- pictures ----------

    private static Bitmap Crop(Bitmap source, Rectangle part)
    {
        var bitmap = new Bitmap(part.Width, part.Height, PixelFormat.Format32bppRgb);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.CompositingMode = CompositingMode.SourceCopy;
            g.InterpolationMode = InterpolationMode.NearestNeighbor;
            g.DrawImage(source, new Rectangle(0, 0, part.Width, part.Height), part, GraphicsUnit.Pixel);
        }
        return bitmap;
    }

    private static Bitmap Resize(Bitmap source, int width, int height)
    {
        var bitmap = new Bitmap(width, height, PixelFormat.Format32bppRgb);
        using (var g = Graphics.FromImage(bitmap))
        using (var attributes = new ImageAttributes())
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;
            attributes.SetWrapMode(WrapMode.TileFlipXY);
            g.DrawImage(source, new Rectangle(0, 0, width, height), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel, attributes);
        }
        return bitmap;
    }

    // Fit the long side within maxEdge; a zoomed region may be enlarged up to `upscale` times.
    private static Dictionary<string, object> Picture(Bitmap source, Rectangle part, long maxEdge, double upscale)
    {
        Bitmap cropped = null, sized = null;
        try
        {
            cropped = part.X == 0 && part.Y == 0 && part.Width == source.Width && part.Height == source.Height ? source : Crop(source, part);
            double scale = Math.Min((double)maxEdge / Math.Max(part.Width, part.Height), Math.Max(1.0, upscale));
            int width = Math.Max(1, (int)Math.Round(part.Width * scale)), height = Math.Max(1, (int)Math.Round(part.Height * scale));
            sized = width == part.Width && height == part.Height ? cropped : Resize(cropped, width, height);
            using (var stream = new MemoryStream())
            {
                sized.Save(stream, ImageFormat.Png);
                return new Dictionary<string, object> {
                    { "png", Convert.ToBase64String(stream.ToArray()) }, { "width", width }, { "height", height },
                    { "scale", (double)width / part.Width },
                    { "regionX", part.X }, { "regionY", part.Y }, { "regionWidth", part.Width }, { "regionHeight", part.Height } };
            }
        }
        finally
        {
            if (sized != null && sized != cropped) sized.Dispose();
            if (cropped != null && cropped != source) cropped.Dispose();
        }
    }

    // A capture that drew nothing comes back one flat colour (usually black).
    private static bool Blank(Bitmap bitmap)
    {
        int first = bitmap.GetPixel(0, 0).ToArgb();
        for (int i = 0; i < 24; i++)
            for (int j = 0; j < 24; j++)
                if (bitmap.GetPixel(Math.Min(bitmap.Width - 1, i * bitmap.Width / 24 + 1), Math.Min(bitmap.Height - 1, j * bitmap.Height / 24 + 1)).ToArgb() != first) return false;
        return true;
    }

    private static Bitmap FromScreen(Rectangle area)
    {
        var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppRgb);
        try
        {
            using (var g = Graphics.FromImage(bitmap)) g.CopyFromScreen(area.X, area.Y, 0, 0, area.Size, CopyPixelOperation.SourceCopy);
        }
        catch (Exception)
        {
            bitmap.Dispose();
            throw new InvalidOperationException("The screen can't be captured now: it may be locked, or a Windows security prompt is showing.");
        }
        return bitmap;
    }

    private sealed class Policy
    {
        public HashSet<string> Exes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<long> HidePids = new HashSet<long>();
        public bool Allows(Win w)
        {
            return w.Exe.Length > 0 && Exes.Contains(w.Exe) && !HidePids.Contains(w.Pid) && !HidePids.Contains(w.AppPid);
        }
    }

    private static Policy PolicyOf(Dictionary<string, object> r)
    {
        var policy = new Policy();
        foreach (object exe in Items(r, "allow")) if (exe != null) policy.Exes.Add(Convert.ToString(exe));
        foreach (object pid in Items(r, "hidePids")) policy.HidePids.Add(Convert.ToInt64(pid));
        return policy;
    }

    // The screen over `area`, with every window of an app outside the policy painted over, so the
    // agent sees only what Fangxin approved. Windows are painted from the bottom up: an approved
    // window shows its real pixels, any other window is a plain box naming only its app.
    private static Bitmap Covered(Rectangle area, Policy policy, List<string> hidden, List<string> shown, string selfLabel)
    {
        var windows = Windows(new Dictionary<uint, Proc>());
        using (var screen = FromScreen(area))
        {
            var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppRgb);
            using (var g = Graphics.FromImage(bitmap))
            using (var fill = new SolidBrush(Cover))
            using (var edge = new Pen(CoverEdge))
            {
                g.Clear(Cover);
                g.CompositingMode = CompositingMode.SourceCopy;
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                var covered = new List<KeyValuePair<Rectangle, string>>();
                for (int i = windows.Count - 1; i >= 0; i--)
                {
                    var w = windows[i];
                    if (w.Minimized || w.ClickThrough || w.Invisible) continue;
                    var part = Rectangle.Intersect(w.Bounds, area);
                    if (part.Width <= 0 || part.Height <= 0) continue;
                    var local = new Rectangle(part.X - area.X, part.Y - area.Y, part.Width, part.Height);
                    if (policy.Allows(w))
                    {
                        // Windows 11 draws a window's border and rounded corners partly see-through,
                        // so its outer few pixels show what is underneath: keep them covered.
                        double scale = MonitorScale(w.Handle);
                        int inset = (int)Math.Ceiling(2 * scale), radius = (int)Math.Round(8 * scale);
                        var inner = Rectangle.Intersect(Rectangle.Inflate(w.Bounds, -inset, -inset), area);
                        if (inner.Width <= 0 || inner.Height <= 0) continue;
                        var innerLocal = new Rectangle(inner.X - area.X, inner.Y - area.Y, inner.Width, inner.Height);
                        var shape = Rectangle.Inflate(w.Bounds, -inset, -inset);
                        shape.Offset(-area.X, -area.Y);
                        using (var outline = Rounded(shape, Math.Max(0, radius - inset)))
                        {
                            g.SetClip(outline);
                            g.DrawImage(screen, innerLocal, innerLocal, GraphicsUnit.Pixel);
                            g.ResetClip();
                        }
                        if (!shown.Contains(w.App)) shown.Add(w.App);
                    }
                    else
                    {
                        g.FillRectangle(fill, local);
                        g.DrawRectangle(edge, local.X, local.Y, Math.Max(0, local.Width - 1), Math.Max(0, local.Height - 1));
                        string label = policy.HidePids.Contains(w.Pid) ? selfLabel : w.App;
                        covered.Add(new KeyValuePair<Rectangle, string>(local, label));
                        if (local.Width >= 8 && local.Height >= 8 && !hidden.Contains(label)) hidden.Add(label);
                    }
                }
                // Name each box whose centre is still its own (nothing approved drawn over it).
                g.CompositingMode = CompositingMode.SourceOver;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                using (var font = new Font("Segoe UI", 13f, FontStyle.Regular, GraphicsUnit.Pixel))
                using (var ink = new SolidBrush(Color.White))
                using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                {
                    for (int i = 0; i < covered.Count; i++)
                    {
                        var box = covered[i].Key;
                        if (box.Width < 120 || box.Height < 36) continue;
                        var centre = new Point(box.X + box.Width / 2, box.Y + box.Height / 2);
                        bool over = false;
                        for (int j = i + 1; j < covered.Count && !over; j++) over = covered[j].Key.Contains(centre);
                        if (over || bitmap.GetPixel(centre.X, centre.Y).ToArgb() != Cover.ToArgb()) continue;
                        g.DrawString("Not shared: " + covered[i].Value, font, ink, new RectangleF(box.X + 4, centre.Y - 12, box.Width - 8, 24), format);
                    }
                }
            }
            return bitmap;
        }
    }

    private static GraphicsPath Rounded(Rectangle box, int radius)
    {
        var path = new GraphicsPath();
        int d = Math.Min(radius * 2, Math.Min(box.Width, box.Height));
        if (d < 2) { path.AddRectangle(box); return path; }
        path.AddArc(box.X, box.Y, d, d, 180, 90);
        path.AddArc(box.Right - d, box.Y, d, d, 270, 90);
        path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
        path.AddArc(box.X, box.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static object CaptureScreen(Dictionary<string, object> r)
    {
        var area = new Rectangle((int)Number(r, "x", 0), (int)Number(r, "y", 0), (int)Number(r, "width", 0), (int)Number(r, "height", 0));
        if (area.Width <= 0 || area.Height <= 0 || area.Width > 32768 || area.Height > 32768) throw new ArgumentException("No area to capture.");
        var hidden = new List<string>();
        var shown = new List<string>();
        using (var bitmap = Covered(area, PolicyOf(r), hidden, shown, Text(r, "selfLabel") ?? "Work"))
        {
            var region = Region(r, area.Width, area.Height);
            var picture = Picture(bitmap, region ?? new Rectangle(0, 0, area.Width, area.Height), Number(r, "maxEdge", 1280), Real(r, "upscale", 1));
            picture["x"] = area.X; picture["y"] = area.Y; picture["frameWidth"] = area.Width; picture["frameHeight"] = area.Height;
            picture["hidden"] = hidden; picture["shown"] = shown; picture["method"] = "screen";
            return picture;
        }
    }

    // One window, even behind others (PrintWindow); not a minimized one. If the window draws
    // nothing for PrintWindow, its part of the screen is used instead, covered as above.
    private static object CaptureWindow(Dictionary<string, object> r)
    {
        var hwnd = new IntPtr(Number(r, "hwnd", 0));
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) throw new ArgumentException("That window is gone. List the windows again.");
        if (IsIconic(hwnd)) throw new InvalidOperationException("That window is minimized, so there is nothing to capture. Ask the user to restore it.");
        RECT outer;
        if (!GetWindowRect(hwnd, out outer)) throw new InvalidOperationException("That window has no size.");
        var frame = FrameOf(hwnd);
        var whole = Rectangle.FromLTRB(outer.Left, outer.Top, outer.Right, outer.Bottom);
        if (whole.Width <= 0 || whole.Height <= 0 || whole.Width > 32768 || whole.Height > 32768) throw new InvalidOperationException("That window has no size.");
        frame = Rectangle.Intersect(frame, whole);
        if (frame.Width <= 0 || frame.Height <= 0) frame = whole;
        Bitmap shot = new Bitmap(whole.Width, whole.Height, PixelFormat.Format32bppRgb);
        string method = "window";
        try
        {
            using (var g = Graphics.FromImage(shot))
            {
                IntPtr hdc = g.GetHdc();
                try { PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT); }
                finally { g.ReleaseHdc(hdc); }
            }
            double drawn = DrawScale(hwnd);
            if (drawn < 1)
            {
                var own = new Rectangle(0, 0, Math.Max(1, (int)Math.Round(whole.Width * drawn)), Math.Max(1, (int)Math.Round(whole.Height * drawn)));
                using (var small = Crop(shot, own))
                {
                    var enlarged = Resize(small, whole.Width, whole.Height);
                    shot.Dispose();
                    shot = enlarged;
                }
            }
            var inFrame = new Rectangle(frame.X - whole.X, frame.Y - whole.Y, frame.Width, frame.Height);
            Bitmap framed = Crop(shot, inFrame);
            shot.Dispose();
            shot = framed;
            if (Blank(shot))
            {
                shot.Dispose();
                shot = Covered(frame, PolicyOf(r), new List<string>(), new List<string>(), Text(r, "selfLabel") ?? "Work");
                method = "screen";
            }
            var region = Region(r, frame.Width, frame.Height);
            var picture = Picture(shot, region ?? new Rectangle(0, 0, frame.Width, frame.Height), Number(r, "maxEdge", 1280), Real(r, "upscale", 1));
            picture["x"] = frame.X; picture["y"] = frame.Y; picture["frameWidth"] = frame.Width; picture["frameHeight"] = frame.Height;
            picture["method"] = method;
            return picture;
        }
        finally { shot.Dispose(); }
    }

    // ---------- UI Automation ----------

    // The last few inspections, so a ref can be looked at again (styles) or acted on, and the
    // window each one read.
    private static readonly Dictionary<string, List<AutomationElement>> Snapshots = new Dictionary<string, List<AutomationElement>>();
    private static readonly Dictionary<string, IntPtr> SnapshotWindows = new Dictionary<string, IntPtr>();
    private static readonly Queue<string> SnapshotOrder = new Queue<string>();

    private static CacheRequest InspectRequest()
    {
        var request = new CacheRequest { TreeFilter = Automation.ControlViewCondition, AutomationElementMode = AutomationElementMode.Full };
        foreach (var property in Wanted) request.Add(property);
        return request;
    }

    private static readonly AutomationProperty[] Wanted = {
        AutomationElement.ControlTypeProperty, AutomationElement.LocalizedControlTypeProperty, AutomationElement.NameProperty,
        AutomationElement.AutomationIdProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty,
        AutomationElement.IsOffscreenProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty,
        AutomationElement.HelpTextProperty, AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty,
        AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
        AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty,
        AutomationElement.IsRangeValuePatternAvailableProperty, AutomationElement.IsScrollPatternAvailableProperty,
        ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty,
        SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty,
        RangeValuePattern.ValueProperty, RangeValuePattern.MinimumProperty, RangeValuePattern.MaximumProperty,
    };

    private static object Cached(AutomationElement element, AutomationProperty property)
    {
        try
        {
            object value = element.GetCachedPropertyValue(property, true);
            return value == AutomationElement.NotSupported ? null : value;
        }
        catch (InvalidOperationException) { return null; }
        catch (ElementNotAvailableException) { return null; }
    }

    private static bool Flag(AutomationElement element, AutomationProperty property)
    {
        object value = Cached(element, property);
        return value is bool && (bool)value;
    }

    private static string Clip(string text, int max)
    {
        if (text == null) return null;
        text = text.Replace("\r\n", "\n").Replace('\r', '\n');
        return text.Length > max ? text.Substring(0, max) + "…" : text;
    }

    private static Dictionary<string, object> Describe(AutomationElement element, int index, int depth)
    {
        var item = new Dictionary<string, object> { { "ref", index }, { "depth", depth } };
        var type = Cached(element, AutomationElement.ControlTypeProperty) as ControlType;
        string role = type != null ? type.ProgrammaticName.Replace("ControlType.", "") : "Unknown";
        item["role"] = role;
        string localized = Cached(element, AutomationElement.LocalizedControlTypeProperty) as string;
        if (!String.IsNullOrEmpty(localized) && !localized.Replace(" ", "").Equals(role, StringComparison.OrdinalIgnoreCase)) item["kind"] = localized;
        string name = Cached(element, AutomationElement.NameProperty) as string;
        if (!String.IsNullOrEmpty(name)) item["name"] = Clip(name, 300);
        string automationId = Cached(element, AutomationElement.AutomationIdProperty) as string;
        if (!String.IsNullOrEmpty(automationId) && automationId.Length <= 80) item["id"] = automationId;
        string help = Cached(element, AutomationElement.HelpTextProperty) as string;
        if (!String.IsNullOrEmpty(help)) item["help"] = Clip(help, 160);
        bool password = Flag(element, AutomationElement.IsPasswordProperty);
        if (password) item["password"] = true;
        if (Flag(element, AutomationElement.IsValuePatternAvailableProperty) && !password)
        {
            string value = Cached(element, ValuePattern.ValueProperty) as string;
            if (value != null && value != name) item["value"] = Clip(value, 300);
            if (Flag(element, ValuePattern.IsReadOnlyProperty)) item["readOnly"] = true;
        }
        if (Flag(element, AutomationElement.IsTogglePatternAvailableProperty))
        {
            object toggle = Cached(element, TogglePattern.ToggleStateProperty);
            if (toggle != null) item["toggle"] = toggle.ToString();
        }
        if (Flag(element, AutomationElement.IsSelectionItemPatternAvailableProperty)) item["selected"] = Flag(element, SelectionItemPattern.IsSelectedProperty);
        if (Flag(element, AutomationElement.IsExpandCollapsePatternAvailableProperty))
        {
            object state = Cached(element, ExpandCollapsePattern.ExpandCollapseStateProperty);
            if (state != null && state.ToString() != "LeafNode") item["expanded"] = state.ToString();
        }
        if (Flag(element, AutomationElement.IsRangeValuePatternAvailableProperty))
            item["range"] = new Dictionary<string, object> {
                { "value", Cached(element, RangeValuePattern.ValueProperty) }, { "min", Cached(element, RangeValuePattern.MinimumProperty) },
                { "max", Cached(element, RangeValuePattern.MaximumProperty) } };
        if (Flag(element, AutomationElement.IsInvokePatternAvailableProperty)) item["invoke"] = true;
        if (Flag(element, AutomationElement.IsTextPatternAvailableProperty)) item["text"] = true;
        if (Flag(element, AutomationElement.IsScrollPatternAvailableProperty)) item["scroll"] = true;
        object enabled = Cached(element, AutomationElement.IsEnabledProperty);
        if (enabled is bool && !(bool)enabled) item["disabled"] = true;
        if (Flag(element, AutomationElement.IsOffscreenProperty)) item["offscreen"] = true;
        if (Flag(element, AutomationElement.HasKeyboardFocusProperty)) item["focused"] = true;
        object bounds = Cached(element, AutomationElement.BoundingRectangleProperty);
        if (bounds is System.Windows.Rect)
        {
            var rect = (System.Windows.Rect)bounds;
            if (!rect.IsEmpty && !Double.IsInfinity(rect.Width))
                item["rect"] = new[] { (int)Math.Round(rect.X), (int)Math.Round(rect.Y), (int)Math.Round(rect.Width), (int)Math.Round(rect.Height) };
        }
        return item;
    }

    // Depth first, in reading order; an explicit stack keeps deep trees off the call stack.
    // Returns whether it stopped at the limit.
    private static bool Walk(IntPtr hwnd, CacheRequest request, int limit, int maxDepth, List<AutomationElement> elements, List<Dictionary<string, object>> items)
    {
        using (request.Activate())
        {
            AutomationElement root = AutomationElement.FromHandle(hwnd).GetUpdatedCache(request);
            var walker = TreeWalker.ControlViewWalker;
            var stack = new Stack<KeyValuePair<AutomationElement, int>>();
            stack.Push(new KeyValuePair<AutomationElement, int>(root, 0));
            while (stack.Count > 0)
            {
                var top = stack.Pop();
                if (elements.Count >= limit) return true;
                elements.Add(top.Key);
                items.Add(Describe(top.Key, elements.Count - 1, top.Value));
                if (top.Value >= maxDepth) continue;
                var children = new List<AutomationElement>();
                try
                {
                    for (var child = walker.GetFirstChild(top.Key, request); child != null && children.Count < 2000; child = walker.GetNextSibling(child, request))
                        children.Add(child);
                }
                catch (ElementNotAvailableException) { }
                for (int i = children.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(children[i], top.Value + 1));
            }
        }
        return false;
    }

    private static object Inspect(Dictionary<string, object> r)
    {
        var hwnd = new IntPtr(Number(r, "hwnd", 0));
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) throw new ArgumentException("That window is gone. List the windows again.");
        int limit = (int)Math.Max(1, Math.Min(Number(r, "max", 1500), 5000));
        int maxDepth = (int)Math.Max(1, Math.Min(Number(r, "depth", 60), 200));
        var request = InspectRequest();
        var elements = new List<AutomationElement>();
        var items = new List<Dictionary<string, object>>();
        var timer = Stopwatch.StartNew();
        bool truncated = Walk(hwnd, request, limit, maxDepth, elements, items);
        // Chromium (Chrome, Edge, Electron apps such as Claude's) builds its page tree only once a
        // reader asks, which the first walk just did: give it a moment and walk again.
        var cls = new StringBuilder(256);
        GetClassName(hwnd, cls, cls.Capacity);
        for (int tries = 0; tries < 4 && cls.ToString().StartsWith("Chrome_WidgetWin") && !items.Exists(i => (string)i["role"] == "Document"); tries++)
        {
            System.Threading.Thread.Sleep(tries == 0 ? 300 : 500);
            elements.Clear();
            items.Clear();
            truncated = Walk(hwnd, request, limit, maxDepth, elements, items);
        }
        string snapshot = Guid.NewGuid().ToString("N").Substring(0, 12);
        Snapshots[snapshot] = elements;
        SnapshotWindows[snapshot] = hwnd;
        SnapshotOrder.Enqueue(snapshot);
        while (SnapshotOrder.Count > 12)
        {
            string old = SnapshotOrder.Dequeue();
            Snapshots.Remove(old);
            SnapshotWindows.Remove(old);
        }
        return new Dictionary<string, object> { { "snapshot", snapshot }, { "elements", items }, { "truncated", truncated }, { "ms", timer.ElapsedMilliseconds } };
    }

    private static AutomationElement FromSnapshot(Dictionary<string, object> r)
    {
        List<AutomationElement> elements;
        string snapshot = Text(r, "snapshot");
        if (snapshot == null || !Snapshots.TryGetValue(snapshot, out elements)) throw new ArgumentException("Inspect the window again; that list of refs is gone.");
        long index = Number(r, "ref", -1);
        if (index < 0 || index >= elements.Count) throw new ArgumentException("No such ref. Inspect the window again.");
        return elements[(int)index];
    }

    private static string Colour(object value)
    {
        if (!(value is int)) return null;
        int c = (int)value;
        return String.Format("#{0:x2}{1:x2}{2:x2}", c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff);
    }

    private static object Attribute(TextPatternRange range, AutomationTextAttribute attribute)
    {
        object value = range.GetAttributeValue(attribute);
        if (value == AutomationElement.NotSupported) return null;
        if (value == TextPattern.MixedAttributeValue) return "mixed";
        return value;
    }

    private static Dictionary<string, object> FormatRun(TextPatternRange range, string text)
    {
        var run = new Dictionary<string, object> { { "text", Clip(text, 80) } };
        object font = Attribute(range, TextPattern.FontNameAttribute);
        if (font != null) run["font"] = font;
        object size = Attribute(range, TextPattern.FontSizeAttribute);
        if (size is double) { run["sizePt"] = Math.Round((double)size, 2); run["sizePx"] = Math.Round((double)size * 96 / 72, 1); }
        else if (size != null) run["sizePt"] = size;
        object weight = Attribute(range, TextPattern.FontWeightAttribute);
        if (weight != null) run["weight"] = weight;
        object italic = Attribute(range, TextPattern.IsItalicAttribute);
        if (italic is bool && (bool)italic) run["italic"] = true;
        object fore = Attribute(range, TextPattern.ForegroundColorAttribute);
        if (fore != null) run["colour"] = Colour(fore) ?? fore;
        object back = Attribute(range, TextPattern.BackgroundColorAttribute);
        if (back != null) run["background"] = Colour(back) ?? back;
        return run;
    }

    // The text styles of one element: its runs of the same format, from the nearest text provider.
    private static object Styles(Dictionary<string, object> r)
    {
        var element = FromSnapshot(r);
        int max = (int)Math.Max(1, Math.Min(Number(r, "max", 40), 200));
        TextPatternRange range = null;
        object pattern;
        if (element.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) range = ((TextPattern)pattern).DocumentRange;
        else
        {
            var walker = TreeWalker.ControlViewWalker;
            var parent = walker.GetParent(element);
            for (int i = 0; parent != null && i < 40 && range == null; i++, parent = walker.GetParent(parent))
            {
                if (!parent.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) continue;
                try { range = ((TextPattern)pattern).RangeFromChild(element); }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
            }
        }
        if (range == null) return new Dictionary<string, object> { { "supported", false } };
        var runs = new List<Dictionary<string, object>>();
        var cursor = range.Clone();
        cursor.MoveEndpointByRange(TextPatternRangeEndpoint.End, cursor, TextPatternRangeEndpoint.Start);
        bool more = false;
        while (cursor.CompareEndpoints(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End) < 0)
        {
            if (runs.Count >= max) { more = true; break; }
            var unit = cursor.Clone();
            unit.ExpandToEnclosingUnit(TextUnit.Format);
            if (unit.CompareEndpoints(TextPatternRangeEndpoint.Start, cursor, TextPatternRangeEndpoint.Start) < 0)
                unit.MoveEndpointByRange(TextPatternRangeEndpoint.Start, cursor, TextPatternRangeEndpoint.Start);
            if (unit.CompareEndpoints(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.End) > 0)
                unit.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.End);
            if (unit.CompareEndpoints(TextPatternRangeEndpoint.End, cursor, TextPatternRangeEndpoint.Start) <= 0)
            {
                // No progress by format: step one character so the loop always ends.
                if (cursor.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1) == 0) break;
                unit = cursor.Clone();
            }
            string text = unit.GetText(200);
            if (text.Trim().Length > 0) runs.Add(FormatRun(unit, text));
            cursor.MoveEndpointByRange(TextPatternRangeEndpoint.Start, unit, TextPatternRangeEndpoint.End);
            cursor.MoveEndpointByRange(TextPatternRangeEndpoint.End, cursor, TextPatternRangeEndpoint.Start);
        }
        return new Dictionary<string, object> { { "supported", true }, { "runs", runs }, { "more", more } };
    }

    // ---------- whose window, and may input reach it ----------

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X, Y; }

    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint to, bool on);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern short VkKeyScan(char c);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int length, out int returned);

    private const uint GA_ROOT = 2;

    // Elevated, or not known (another user's, protected): Windows drops input to these from a
    // normal process without a word, so the helper says so first.
    private static bool Elevated(uint pid)
    {
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return true;
        try
        {
            IntPtr token;
            if (!OpenProcessToken(process, 8, out token)) return true; // TOKEN_QUERY
            try
            {
                int elevated, size;
                return !GetTokenInformation(token, 20, out elevated, 4, out size) || elevated != 0; // TokenElevation
            }
            finally { CloseHandle(token); }
        }
        finally { CloseHandle(process); }
    }

    private static int selfElevated = -1;
    private static bool SelfElevated()
    {
        if (selfElevated < 0) selfElevated = Elevated((uint)Process.GetCurrentProcess().Id) ? 1 : 0;
        return selfElevated == 1;
    }

    private static Dictionary<string, object> Refused(string why)
    {
        return new Dictionary<string, object> { { "refused", why } };
    }

    // The app that owns `hwnd`'s top-level window, and whether Work's policy lets input reach it:
    // no "refused" key when it does; else "own" (Work's), "not-allowed", "elevated" or "nothing".
    private static Dictionary<string, object> CheckWindow(IntPtr hwnd, Policy policy)
    {
        if (hwnd == IntPtr.Zero) return Refused("nothing");
        IntPtr root = GetAncestor(hwnd, GA_ROOT);
        if (root == IntPtr.Zero) root = hwnd;
        uint pid;
        GetWindowThreadProcessId(root, out pid);
        uint appPid = pid;
        var cache = new Dictionary<uint, Proc>();
        var proc = ProcessOf(pid, cache);
        if (Path.GetFileName(proc.Exe).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase))
        {
            IntPtr core = FindWindowEx(root, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
            uint corePid;
            if (core != IntPtr.Zero && GetWindowThreadProcessId(core, out corePid) != 0 && corePid != 0) { appPid = corePid; proc = ProcessOf(corePid, cache); }
        }
        var result = new Dictionary<string, object> { { "app", proc.Name }, { "exe", proc.Exe }, { "window", root.ToInt64() } };
        if (policy.HidePids.Contains(pid) || policy.HidePids.Contains(appPid)) result["refused"] = "own";
        else if (proc.Exe.Length == 0 || !policy.Exes.Contains(proc.Exe)) result["refused"] = "not-allowed";
        else if (!SelfElevated() && (Elevated(pid) || Elevated(appPid))) result["refused"] = "elevated";
        return result;
    }

    private static Dictionary<string, object> AtPoint(int x, int y, Policy policy)
    {
        var point = new POINT { X = x, Y = y };
        return CheckWindow(WindowFromPoint(point), policy);
    }

    // Bring a window to the front, restoring it if minimized. Windows lets a background process do
    // this only in some cases; joining the front window's input usually suffices. A click brings a
    // window forward anyway, so a failure here is not an error by itself.
    private static bool BringForward(IntPtr hwnd)
    {
        if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); Thread.Sleep(250); } // SW_RESTORE
        if (GetAncestor(GetForegroundWindow(), GA_ROOT) == hwnd) return true;
        IntPtr front = GetForegroundWindow();
        uint ignored;
        uint frontThread = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, out ignored);
        uint me = GetCurrentThreadId();
        bool attached = frontThread != 0 && frontThread != me && AttachThreadInput(me, frontThread, true);
        try
        {
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        finally { if (attached) AttachThreadInput(me, frontThread, false); }
        for (int i = 0; i < 10; i++)
        {
            if (GetAncestor(GetForegroundWindow(), GA_ROOT) == hwnd) return true;
            Thread.Sleep(30);
        }
        return false;
    }

    // The window in front, for keys: it must be an allowed app's. `bring`, when given and allowed,
    // is brought forward first if the front window isn't allowed.
    private static Dictionary<string, object> Front(IntPtr bring, Policy policy)
    {
        var check = CheckWindow(GetForegroundWindow(), policy);
        if (!check.ContainsKey("refused") || bring == IntPtr.Zero || !IsWindow(bring)) return check;
        if (CheckWindow(bring, policy).ContainsKey("refused")) return check;
        BringForward(bring);
        return CheckWindow(GetForegroundWindow(), policy);
    }

    // The app of the window in front, as the user sees it: nothing but its name and program.
    private static object FrontApp(Policy policy)
    {
        var check = CheckWindow(GetForegroundWindow(), policy);
        var result = new Dictionary<string, object>();
        foreach (string key in new[] { "app", "exe" }) if (check.ContainsKey(key)) result[key] = check[key];
        return result;
    }

    // The control at a point, for the ring that shows where a press will land. An app that doesn't
    // answer soon gets none: the ring is then a circle at the point.
    private static int[] ControlAt(int x, int y)
    {
        int[] box = null;
        var worker = new Thread(() => {
            try
            {
                var element = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (element == null) return;
                var rect = element.Current.BoundingRectangle;
                if (!rect.IsEmpty && !Double.IsInfinity(rect.Width) && rect.Contains(x, y))
                    box = new[] { (int)Math.Round(rect.X), (int)Math.Round(rect.Y), (int)Math.Round(rect.Width), (int)Math.Round(rect.Height) };
            }
            catch (Exception) { }
        });
        worker.IsBackground = true;
        worker.Start();
        return worker.Join(250) ? box : null;
    }

    private static bool FocusedIsPassword()
    {
        try
        {
            var focused = AutomationElement.FocusedElement;
            return focused != null && focused.Current.IsPassword;
        }
        catch (Exception) { return false; }
    }

    // ---------- acting on a control (UI Automation, no pointer) ----------

    private static string Abilities(AutomationElement element)
    {
        var can = new List<string>();
        object ignored;
        if (element.TryGetCurrentPattern(InvokePattern.Pattern, out ignored)) can.Add("invoke");
        if (element.TryGetCurrentPattern(TogglePattern.Pattern, out ignored)) can.Add("toggle");
        if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out ignored)) can.Add("select");
        if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out ignored)) { can.Add("expand"); can.Add("collapse"); }
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out ignored) || element.TryGetCurrentPattern(RangeValuePattern.Pattern, out ignored)) can.Add("set_value");
        if (element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out ignored)) can.Add("scroll_into_view");
        can.Add("focus");
        return "It can: " + String.Join(", ", can.ToArray()) + ".";
    }

    private static object Need(AutomationElement element, AutomationPattern pattern, string action)
    {
        object found;
        if (!element.TryGetCurrentPattern(pattern, out found))
            throw new InvalidOperationException("This control can't " + action + ". " + Abilities(element) + " A click on it may still work.");
        return found;
    }

    private static object Act(Dictionary<string, object> r)
    {
        string snapshot = Text(r, "snapshot");
        IntPtr hwnd;
        if (snapshot == null || !SnapshotWindows.TryGetValue(snapshot, out hwnd)) throw new ArgumentException("Inspect the window again; that list of refs is gone.");
        if (hwnd.ToInt64() != Number(r, "hwnd", 0)) throw new ArgumentException("Those refs belong to another window. Inspect this one.");
        if (!IsWindow(hwnd)) throw new ArgumentException("That window is gone. List the windows again.");
        var check = CheckWindow(hwnd, PolicyOf(r));
        if (check.ContainsKey("refused")) return check;
        var element = FromSnapshot(r);
        string action = Text(r, "action");
        string value = Text(r, "value");
        Action run;
        switch (action)
        {
            case "invoke": { var p = (InvokePattern)Need(element, InvokePattern.Pattern, "be invoked"); run = () => p.Invoke(); break; }
            case "toggle": { var p = (TogglePattern)Need(element, TogglePattern.Pattern, "be toggled"); run = () => p.Toggle(); break; }
            case "select": { var p = (SelectionItemPattern)Need(element, SelectionItemPattern.Pattern, "be selected"); run = () => p.Select(); break; }
            case "expand": { var p = (ExpandCollapsePattern)Need(element, ExpandCollapsePattern.Pattern, "expand"); run = () => p.Expand(); break; }
            case "collapse": { var p = (ExpandCollapsePattern)Need(element, ExpandCollapsePattern.Pattern, "collapse"); run = () => p.Collapse(); break; }
            case "scroll_into_view": { var p = (ScrollItemPattern)Need(element, ScrollItemPattern.Pattern, "scroll into view"); run = () => p.ScrollIntoView(); break; }
            case "focus": run = () => element.SetFocus(); break;
            case "set_value":
            {
                if (value == null) throw new ArgumentException("set_value needs a value.");
                if (element.Current.IsPassword) { var refused = Refused("password"); refused["app"] = check["app"]; return refused; }
                object found;
                if (element.TryGetCurrentPattern(ValuePattern.Pattern, out found))
                {
                    var p = (ValuePattern)found;
                    if (p.Current.IsReadOnly) throw new InvalidOperationException("This control is read-only.");
                    run = () => p.SetValue(value);
                }
                else if (element.TryGetCurrentPattern(RangeValuePattern.Pattern, out found))
                {
                    var p = (RangeValuePattern)found;
                    double number;
                    if (!Double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out number)) throw new ArgumentException("This control takes a number.");
                    run = () => p.SetValue(number);
                }
                else throw new InvalidOperationException("This control has no value to set. " + Abilities(element));
                break;
            }
            default: throw new ArgumentException("Unknown action: " + action);
        }
        // An app may not return from an action until a dialog it opened closes: wait a while, not forever.
        IntPtr before = GetForegroundWindow();
        Exception failure = null;
        var worker = new Thread(() => { try { run(); } catch (Exception error) { failure = error; } });
        worker.IsBackground = true;
        worker.Start();
        bool finished = worker.Join(5000);
        // Some controls take the focus when set (a classic text box does): give the front back to the
        // window the user had there, so her typing doesn't land in the app. "focus" is meant to move it.
        if (action != "focus" && before != IntPtr.Zero && IsWindow(before))
        {
            Thread.Sleep(60);
            if (GetForegroundWindow() != before) BringForward(before);
        }
        if (finished && failure != null)
        {
            if (failure is InvalidOperationException && !(failure is ElementNotEnabledException) && !(failure is ElementNotAvailableException))
                throw new InvalidOperationException("The app refused: " + failure.Message);
            throw failure;
        }
        var result = new Dictionary<string, object> { { "done", true }, { "app", check["app"] } };
        if (!finished) { result["pending"] = true; return result; }
        Thread.Sleep(120);
        try { result["element"] = Describe(element.GetUpdatedCache(InspectRequest()), (int)Number(r, "ref", 0), 0); }
        catch (ElementNotAvailableException) { result["gone"] = true; }
        catch (Exception) { }
        return result;
    }

    // ---------- the user's own input, while an agent is in control ----------

    private delegate IntPtr LowLevelProc(int code, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr extra; }

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, LowLevelProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string name);

    private static readonly object WatchLock = new object();
    private static Thread watcher;
    private static uint watcherThread;
    private static bool hooked;
    private static volatile bool watching, interrupted;
    private static bool began; // a press, a wheel turn or a key went out for this request (not only a move)
    private static int sent;   // characters typed for it
    private static volatile int reportedAt; // Environment.TickCount of the last event, 0 for none yet
    // Where the agent last put the pointer: real movement away from it is the user's.
    private static volatile int anchorX, anchorY;
    private static LowLevelProc mouseProc, keyProc;

    // Low-level hooks see every mouse and key event with a flag for input sent by a program, so the
    // user's own input can be told from the agent's. They watch only; nothing is held back.
    private static Dictionary<string, object> Watch(bool on, bool reset)
    {
        lock (WatchLock)
        {
            if (reset)
            {
                interrupted = false;
                reportedAt = 0;
                POINT at;
                if (GetCursorPos(out at)) { anchorX = at.X; anchorY = at.Y; }
            }
            watching = on;
            if (on && watcher == null)
            {
                var started = new ManualResetEvent(false);
                watcher = new Thread(() =>
                {
                    MSG msg;
                    PeekMessage(out msg, IntPtr.Zero, 0, 0, 0); // a message queue, before anyone posts to it
                    watcherThread = GetCurrentThreadId();
                    IntPtr module = GetModuleHandle(null);
                    mouseProc = MouseHook;
                    keyProc = KeyHook;
                    IntPtr mouse = SetWindowsHookEx(14, mouseProc, module, 0); // WH_MOUSE_LL
                    IntPtr keys = SetWindowsHookEx(13, keyProc, module, 0);    // WH_KEYBOARD_LL
                    hooked = mouse != IntPtr.Zero && keys != IntPtr.Zero;
                    started.Set();
                    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
                    if (mouse != IntPtr.Zero) UnhookWindowsHookEx(mouse);
                    if (keys != IntPtr.Zero) UnhookWindowsHookEx(keys);
                });
                watcher.IsBackground = true;
                watcher.Start();
                started.WaitOne(3000);
            }
            else if (!on && watcher != null)
            {
                PostThreadMessage(watcherThread, 0x12, IntPtr.Zero, IntPtr.Zero); // WM_QUIT
                watcher = null;
                hooked = false;
            }
            return new Dictionary<string, object> { { "watching", watching }, { "hooked", hooked } };
        }
    }

    private static void Report(string input)
    {
        interrupted = true;
        // While she goes on, again every half second: Work counts from her last one.
        int now = Environment.TickCount;
        if (reportedAt != 0 && unchecked(now - reportedAt) < 500) return;
        reportedAt = now == 0 ? 1 : now;
        ThreadPool.QueueUserWorkItem(state =>
        {
            try { Send(new Dictionary<string, object> { { "event", "user" }, { "input", input } }); } catch (Exception) { }
        });
    }

    private static IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0 && watching)
        {
            var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
            if ((info.flags & 3) == 0) // neither LLMHF_INJECTED nor LLMHF_LOWER_IL_INJECTED
            {
                int message = wParam.ToInt32();
                if (message != 0x200 || Math.Abs(info.pt.X - anchorX) > 6 || Math.Abs(info.pt.Y - anchorY) > 6)
                {
                    // From where it is now: a mouse that only trembles isn't used.
                    anchorX = info.pt.X;
                    anchorY = info.pt.Y;
                    Report("mouse");
                }
            }
        }
        return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
    }

    private static IntPtr KeyHook(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0 && watching)
        {
            var info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int message = wParam.ToInt32();
            if ((info.flags & 0x12) == 0 && (message == 0x100 || message == 0x104)) Report(info.vkCode == 0x1B ? "esc" : "key");
        }
        return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
    }

    private static void CheckInterrupted()
    {
        if (interrupted) throw new OperationCanceledException("The user used the mouse or a key, so Work paused this.");
    }

    // ---------- sending input ----------

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    // Marks Work's input, for anyone reading it (the hooks tell it apart by the injected flag).
    private static readonly IntPtr Mark = new IntPtr(0x574F524B);
    private const uint MOVE = 0x1, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000, WHEEL = 0x800, HWHEEL = 0x1000;
    private const uint KEYUP = 0x2, EXTENDED = 0x1, UNICODE = 0x4, SCANCODE = 0x8;

    private static void Inject(List<INPUT> inputs)
    {
        if (inputs.Count == 0) return;
        foreach (var input in inputs) if (input.type == 1 || (input.u.mi.dwFlags & MOVE) == 0) began = true;
        if (SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT))) == 0)
            throw new InvalidOperationException("Windows refused the input: the PC may be locked, or a Windows security prompt is showing.");
    }

    private static INPUT Mouse(int dx, int dy, uint data, uint flags)
    {
        return new INPUT { type = 0, u = new InputUnion { mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags, dwExtraInfo = Mark } } };
    }

    private static bool ExtendedKey(ushort vk)
    {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2C || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D ||
            vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
    }

    // By scan code where the key has one: games that read the keyboard directly see those.
    private static INPUT Key(ushort vk, bool up)
    {
        ushort scan = (ushort)MapVirtualKey(vk, 0);
        uint flags = (up ? KEYUP : 0) | (ExtendedKey(vk) ? EXTENDED : 0);
        var ki = scan != 0 ? new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags | SCANCODE, dwExtraInfo = Mark }
                           : new KEYBDINPUT { wVk = vk, dwFlags = flags, dwExtraInfo = Mark };
        return new INPUT { type = 1, u = new InputUnion { ki = ki } };
    }

    private static INPUT Unit(char c, bool up)
    {
        return new INPUT { type = 1, u = new InputUnion { ki = new KEYBDINPUT { wScan = c, dwFlags = UNICODE | (up ? KEYUP : 0), dwExtraInfo = Mark } } };
    }

    private static void MoveTo(int x, int y)
    {
        anchorX = x;
        anchorY = y;
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        int nx = (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1)), ny = (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1));
        Inject(new List<INPUT> { Mouse(nx, ny, 0, MOVE | ABSOLUTE | VIRTUALDESK) });
        POINT at;
        if (GetCursorPos(out at) && (at.X != x || at.Y != y)) SetCursorPos(x, y);
    }

    // Down and up flags of a button, as the user sees it (Windows swaps them for left-handed mice).
    private static uint[] Button(string name)
    {
        bool swapped = GetSystemMetrics(23) != 0; // SM_SWAPBUTTON
        if (name == "middle") return new uint[] { 0x20, 0x40 };
        if ((name == "right") != swapped) return new uint[] { 0x8, 0x10 };
        return new uint[] { 0x2, 0x4 };
    }

    private static List<ushort> Modifiers(Dictionary<string, object> r, string key)
    {
        var list = new List<ushort>();
        foreach (object vk in Items(r, key)) list.Add((ushort)Convert.ToInt32(vk));
        return list;
    }

    private static void Hold(List<ushort> mods, List<ushort> down)
    {
        foreach (var vk in mods) { Inject(new List<INPUT> { Key(vk, false) }); down.Add(vk); }
    }

    private static void Release(List<ushort> down)
    {
        for (int i = down.Count - 1; i >= 0; i--) try { Inject(new List<INPUT> { Key(down[i], true) }); } catch (Exception) { }
        down.Clear();
    }

    private static void Click(int x, int y, string button, int count, List<ushort> mods)
    {
        var flags = Button(button);
        var down = new List<ushort>();
        bool pressed = false;
        try
        {
            MoveTo(x, y);
            Thread.Sleep(40);
            Hold(mods, down);
            for (int i = 0; i < count; i++)
            {
                CheckInterrupted();
                Inject(new List<INPUT> { Mouse(0, 0, 0, flags[0]) });
                pressed = true;
                Thread.Sleep(30);
                Inject(new List<INPUT> { Mouse(0, 0, 0, flags[1]) });
                pressed = false;
                if (i + 1 < count) Thread.Sleep(60);
            }
        }
        finally
        {
            if (pressed) try { Inject(new List<INPUT> { Mouse(0, 0, 0, flags[1]) }); } catch (Exception) { }
            Release(down);
        }
    }

    private static void Drag(int x, int y, int x2, int y2, List<ushort> mods)
    {
        var flags = Button("left");
        var down = new List<ushort>();
        bool pressed = false;
        try
        {
            MoveTo(x, y);
            Thread.Sleep(60);
            Hold(mods, down);
            Inject(new List<INPUT> { Mouse(0, 0, 0, flags[0]) });
            pressed = true;
            Thread.Sleep(80);
            const int steps = 14;
            for (int i = 1; i <= steps; i++)
            {
                CheckInterrupted();
                MoveTo(x + (x2 - x) * i / steps, y + (y2 - y) * i / steps);
                Thread.Sleep(16);
            }
            Thread.Sleep(80);
            Inject(new List<INPUT> { Mouse(0, 0, 0, flags[1]) });
            pressed = false;
        }
        finally
        {
            if (pressed) try { Inject(new List<INPUT> { Mouse(0, 0, 0, flags[1]) }); } catch (Exception) { }
            Release(down);
        }
    }

    private static void Scroll(int x, int y, string direction, int amount, List<ushort> mods)
    {
        var down = new List<ushort>();
        try
        {
            MoveTo(x, y);
            Thread.Sleep(40);
            Hold(mods, down);
            bool sideways = direction == "left" || direction == "right";
            int delta = direction == "up" || direction == "right" ? 120 : -120;
            for (int i = 0; i < amount; i++)
            {
                CheckInterrupted();
                Inject(new List<INPUT> { Mouse(0, 0, (uint)delta, sideways ? HWHEEL : WHEEL) });
                Thread.Sleep(35);
            }
        }
        finally { Release(down); }
    }

    // Clicks, moves, drags and scrolls. Every point is checked first: the window there must belong
    // to an allowed app, not Work, and not run as administrator. `bring`: the window of the last
    // screenshot, brought forward first; `expect`: where it was then (a move refuses the action).
    private static object PointerCommand(Dictionary<string, object> r)
    {
        CheckInterrupted();
        var policy = PolicyOf(r);
        string op = Text(r, "op");
        IntPtr bring = new IntPtr(Number(r, "bring", 0));
        if (bring != IntPtr.Zero)
        {
            if (!IsWindow(bring)) throw new ArgumentException("That window is gone. List the windows again.");
            var owner = CheckWindow(bring, policy);
            if (owner.ContainsKey("refused")) return owner;
            BringForward(bring);
            object expected;
            var expect = r.TryGetValue("expect", out expected) ? expected as Dictionary<string, object> : null;
            if (expect != null)
            {
                var now = FrameOf(bring);
                if (now.X != Number(expect, "x", 0) || now.Y != Number(expect, "y", 0) || now.Width != Number(expect, "width", 0) || now.Height != Number(expect, "height", 0))
                    return Refused("moved");
            }
        }
        POINT at;
        GetCursorPos(out at);
        int x = (int)Number(r, "x", at.X), y = (int)Number(r, "y", at.Y);
        var target = AtPoint(x, y, policy);
        if (target.ContainsKey("refused")) return target;
        int x2 = (int)Number(r, "x2", x), y2 = (int)Number(r, "y2", y);
        if (op == "drag")
        {
            var end = AtPoint(x2, y2, policy);
            if (end.ContainsKey("refused")) { end["end"] = true; return end; }
        }
        // Before a press: the same checks, the window brought forward, and nothing sent. The press checks it all again.
        if (Flag(r, "aim"))
        {
            var aim = new Dictionary<string, object> { { "app", target["app"] }, { "x", x }, { "y", y } };
            int[] box = ControlAt(x, y);
            if (box != null) aim["box"] = box;
            return aim;
        }
        Watch(true, false);
        var mods = Modifiers(r, "mods");
        switch (op)
        {
            case "move": MoveTo(x, y); break;
            case "click": Click(x, y, Text(r, "button") ?? "left", (int)Math.Max(1, Math.Min(Number(r, "count", 1), 3)), mods); break;
            case "drag": Drag(x, y, x2, y2, mods); break;
            case "scroll": Scroll(x, y, Text(r, "direction") ?? "down", (int)Math.Max(1, Math.Min(Number(r, "amount", 3), 30)), mods); break;
            default: throw new ArgumentException("Unknown pointer action: " + op);
        }
        var result = new Dictionary<string, object> { { "done", true }, { "app", target["app"] }, { "x", x }, { "y", y } };
        if (op == "click" || op == "drag")
        {
            // What the agent hit, if what is there now is still an allowed app's.
            Thread.Sleep(150);
            int hx = op == "drag" ? x2 : x, hy = op == "drag" ? y2 : y;
            var now = AtPoint(hx, hy, policy);
            if (now.ContainsKey("refused")) result["covered"] = now["refused"];
            else
            {
                try
                {
                    var element = AutomationElement.FromPoint(new System.Windows.Point(hx, hy));
                    if (element != null)
                    {
                        var info = element.Current;
                        var hit = new Dictionary<string, object> { { "role", info.ControlType.ProgrammaticName.Replace("ControlType.", "") } };
                        if (!String.IsNullOrEmpty(info.Name)) hit["name"] = Clip(info.Name, 120);
                        if (info.IsPassword) hit["password"] = true;
                        result["hit"] = hit;
                    }
                }
                catch (Exception) { }
            }
        }
        return result;
    }

    // Key presses, a chord at a time ({ mods: [vk], vk } or { mods, char }), each to the window in
    // front, checked before every chord: a key can close the app or bring up another.
    private static object KeyCommand(Dictionary<string, object> r)
    {
        CheckInterrupted();
        var policy = PolicyOf(r);
        var front = Front(new IntPtr(Number(r, "bring", 0)), policy);
        if (front.ContainsKey("refused")) return front;
        if (Flag(r, "textual") && FocusedIsPassword()) { var refused = Refused("password"); refused["app"] = front["app"]; return refused; }
        Watch(true, false);
        var chords = Items(r, "chords");
        int hold = (int)Math.Max(0, Math.Min(Number(r, "hold", 0), 5000));
        for (int i = 0; i < chords.Count; i++)
        {
            if (i > 0)
            {
                Thread.Sleep(40);
                var again = CheckWindow(GetForegroundWindow(), policy);
                if (again.ContainsKey("refused")) { again["pressed"] = i; return again; }
            }
            Chord((Dictionary<string, object>)chords[i], hold);
        }
        return new Dictionary<string, object> { { "done", true }, { "app", front["app"] } };
    }

    private static void Chord(Dictionary<string, object> chord, int hold)
    {
        var mods = Modifiers(chord, "mods");
        ushort vk = (ushort)Number(chord, "vk", 0);
        string ch = Text(chord, "char");
        if (vk == 0 && !String.IsNullOrEmpty(ch))
        {
            short code = VkKeyScan(ch[0]);
            if (code == -1)
            {
                if (mods.Count > 0) throw new ArgumentException("The key \"" + ch + "\" isn't on this PC's keyboard layout.");
                Inject(new List<INPUT> { Unit(ch[0], false), Unit(ch[0], true) });
                return;
            }
            vk = (ushort)(code & 0xff);
            int shift = (code >> 8) & 0xff;
            if ((shift & 1) != 0 && !mods.Contains(0x10)) mods.Add(0x10);
            if ((shift & 2) != 0 && !mods.Contains(0x11)) mods.Add(0x11);
            if ((shift & 4) != 0 && !mods.Contains(0x12)) mods.Add(0x12);
        }
        if (vk == 0) throw new ArgumentException("No key to press.");
        var down = new List<ushort>();
        try
        {
            Hold(mods, down);
            CheckInterrupted();
            Inject(new List<INPUT> { Key(vk, false) });
            down.Add(vk);
            for (int waited = 0; waited < hold; waited += 50) { Thread.Sleep(50); CheckInterrupted(); }
            Thread.Sleep(20);
        }
        finally { Release(down); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("winmm.dll")] private static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] private static extern uint timeEndPeriod(uint ms);

    private const int TypeGap = 30, TypeRest = 10, TypeAnswer = 5000, TypeShown = 1000;

    // Waits until the app answers messages again. False: it didn't, for five seconds.
    private static bool Answers()
    {
        var info = new GUITHREADINFO { cbSize = Marshal.SizeOf(typeof(GUITHREADINFO)) };
        IntPtr to = GetGUIThreadInfo(0, ref info) && info.hwndFocus != IntPtr.Zero ? info.hwndFocus : GetForegroundWindow();
        IntPtr ignored;
        return to == IntPtr.Zero || SendMessageTimeout(to, 0, IntPtr.Zero, IntPtr.Zero, 0, TypeAnswer, out ignored) != IntPtr.Zero ||
            Marshal.GetLastWin32Error() != 1460; // ERROR_TIMEOUT; else the window is gone, and the next check sees what is there
    }

    // Reads the characters before the caret as they are typed. Windows 11's Notepad takes key
    // presses in before it looks up their characters, and then finds the newest one sent: anything
    // sent ahead turns into copies of the last. No message tells when it has done so, and a fixed
    // wait fails when the PC is busy, so where the field can be read, the next character waits until
    // this one shows. Elsewhere, and in a field that changes what is typed, there is only the gap.
    private sealed class Follower
    {
        private AutomationElement element;
        private TextPattern field;
        private string last; // what stood before the caret when last read
        private int misses;
        private bool showed; // the character before this one showed

        public Follower()
        {
            TextPattern found = null;
            var timer = Stopwatch.StartNew();
            bool done = Within(1000, () =>
            {
                var focused = AutomationElement.FocusedElement;
                object pattern;
                if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return;
                element = focused;
                timer.Restart();
                if ((last = Before((TextPattern)pattern, Reach)) != null) found = (TextPattern)pattern;
                timer.Stop();
            });
            // A field this slow to read would take longer to follow than it is worth.
            if (done && timer.ElapsedMilliseconds < 80) field = found;
        }

        private const int Reach = 12;

        public bool Following { get { return field != null; } }
        // Set by a miss: the character never came (nothing changed in a field that took the one
        // before, and still has the focus), or the focus went to another field.
        public bool Lost, Moved;

        // Waits for `tail` (the last characters sent) to stand before the caret.
        public bool Shows(string tail)
        {
            Lost = Moved = false;
            bool shown = false;
            string was = last ?? "", now = null;
            // In a row of one character the last of it looks the same before it arrives, so the text
            // must change too, unless a whole reach of them would hide that.
            string added = Spaced(Char.IsLowSurrogate(tail[tail.Length - 1]) ? tail : tail.Substring(tail.Length - 1));
            bool hidden = was.Length >= Reach && (was + added).EndsWith(was, StringComparison.Ordinal);
            var pattern = field;
            var timer = Stopwatch.StartNew();
            Within(TypeShown + 500, () =>
            {
                while (!shown && !interrupted && timer.ElapsedMilliseconds < TypeShown)
                {
                    now = Before(pattern, Reach);
                    if (now == null) return;
                    shown = now.EndsWith(Spaced(tail), StringComparison.Ordinal) && (hidden || now != was);
                    if (!shown) Thread.Sleep(2);
                }
            });
            if (!shown && !interrupted)
            {
                bool same = false;
                bool read = Within(1000, () => { same = Automation.Compare(element, AutomationElement.FocusedElement); });
                Moved = read && !same;
                // Of an emoji's two halves, the second may be the one that never came.
                bool half = tail.Length == 2 && Char.IsLowSurrogate(tail[1]);
                Lost = read && same && now != null && (half ? now.EndsWith(tail.Substring(0, 1), StringComparison.Ordinal) : showed && now == was);
            }
            last = now;
            showed = shown;
            misses = shown ? 0 : misses + 1;
            if (misses == 2 || now == null) field = null;
            return shown;
        }

        private static string Before(TextPattern pattern, int count)
        {
            var selection = pattern.GetSelection();
            if (selection.Length != 1) return null;
            var range = selection[0].Clone();
            range.MoveEndpointByRange(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End);
            range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -count);
            return Spaced(range.GetText(-1));
        }

        private static string Spaced(string text)
        {
            var spaced = new StringBuilder(text.Length);
            foreach (char c in text) spaced.Append(Char.IsWhiteSpace(c) ? ' ' : c);
            return spaced.ToString();
        }
    }

    // Runs UI Automation reads on a thread of their own: an app can hold one up. False: not done in time, or it failed.
    private static bool Within(int ms, Action read)
    {
        bool done = false;
        var worker = new Thread(() => { try { read(); done = true; } catch (Exception) { } });
        worker.IsBackground = true;
        worker.Start();
        return worker.Join(ms) && done;
    }

    private static string Plain(string text)
    {
        var plain = new StringBuilder(text.Length);
        foreach (char c in text) if (!Char.IsWhiteSpace(c) && !Char.IsControl(c)) plain.Append(c);
        return plain.ToString();
    }

    // Whether the focused field reads as typed, spacing aside: the text before the caret, or the
    // field's value where it doesn't say where the caret is. Null when it can't be told.
    private static bool? ReadsAs(string text)
    {
        // A Tab may have moved to another field: only what came after it is in this one.
        text = text.Substring(text.LastIndexOf('\t') + 1);
        string want = Plain(text);
        if (want.Length == 0) return null;
        var field = AutomationElement.FocusedElement;
        if (field == null || field.Current.IsPassword) return null;
        string got;
        object pattern;
        if (field.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
        {
            var selection = ((TextPattern)pattern).GetSelection();
            if (selection.Length != 1) return null;
            var before = selection[0].Clone();
            before.MoveEndpointByRange(TextPatternRangeEndpoint.Start, before, TextPatternRangeEndpoint.End);
            before.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -(text.Length + 8));
            got = Plain(before.GetText(-1));
            if (got.EndsWith(want, StringComparison.Ordinal)) return true;
        }
        else if (field.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
        {
            got = Plain(((ValuePattern)pattern).Current.Value ?? "");
            if (got.Contains(want)) return true;
        }
        else return null;
        // An empty field, or Enter in the text: it may have been sent off, as in a chat.
        if (got.Length == 0 || text.IndexOfAny(new[] { '\n', '\r' }) >= 0) return null;
        return false;
    }

    // Gives the app a moment to show the text. True only when the field says something else.
    private static bool ReadsDifferently(string text)
    {
        bool? same = null;
        return Within(3000, () =>
        {
            for (int i = 0; i < 8; i++)
            {
                same = ReadsAs(text);
                if (same != false) return;
                Thread.Sleep(120);
            }
        }) && same == false;
    }

    // Text as typed characters (Unicode, so any language, past the input method); line breaks as
    // Enter, tabs as Tab. One character at a time, each once the one before shows and after
    // checking the window in front again; after a Tab or Enter, the field too.
    private static object TypeCommand(Dictionary<string, object> r)
    {
        CheckInterrupted();
        var policy = PolicyOf(r);
        var front = Front(new IntPtr(Number(r, "bring", 0)), policy);
        if (front.ContainsKey("refused")) return front;
        if (FocusedIsPassword()) { var refused = Refused("password"); refused["app"] = front["app"]; return refused; }
        Watch(true, false);
        string text = (Text(r, "text") ?? "").Replace("\r\n", "\n");
        int typed = 0, line = 0; // line: where the text since the last Tab or Enter starts
        int field = 0; // where the text of the focused field starts, when an app moved on by itself
        bool moved = false;
        var follower = new Follower();
        IntPtr allowed = IntPtr.Zero;
        timeBeginPeriod(1); // or each short wait takes 16 ms
        try
        {
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                bool enter = c == '\n' || c == '\r', tab = c == '\t';
                var run = new List<INPUT>();
                if (enter || tab) { ushort vk = (ushort)(enter ? 0x0D : 0x09); run.Add(Key(vk, false)); run.Add(Key(vk, true)); }
                else { run.Add(Unit(c, false)); run.Add(Unit(c, true)); }
                CheckInterrupted();
                IntPtr now = GetForegroundWindow();
                if (now != allowed || now == IntPtr.Zero)
                {
                    var check = CheckWindow(now, policy);
                    if (check.ContainsKey("refused")) { check["typed"] = typed; return check; }
                    allowed = now;
                }
                if (moved && !enter && !tab)
                {
                    if (FocusedIsPassword()) { var refused = Refused("password"); refused["app"] = front["app"]; refused["typed"] = typed; return refused; }
                    follower = new Follower();
                    moved = false;
                }
                Inject(run);
                sent = ++typed;
                if (!Answers()) throw new InvalidOperationException("The app stopped answering after " + typed + " of " + text.Length + " characters were sent. Look at what arrived before typing more.");
                if (enter || tab) { moved = true; line = i + 1; Thread.Sleep(60); continue; }
                // Half of a character outside the basic plane (an emoji) doesn't show on its own.
                int from = Math.Max(line, i - 1);
                if (Char.IsHighSurrogate(c) || !follower.Following) { Thread.Sleep(TypeGap); continue; }
                string tail = text.Substring(from, i + 1 - from);
                if (!follower.Shows(tail))
                {
                    if (follower.Moved) { moved = true; line = field = i + 1; }
                    // Notepad drops a key now and then, as after an emoji and a space: once more, if it's still in front.
                    else if (follower.Lost && GetForegroundWindow() == allowed)
                    {
                        CheckInterrupted();
                        Inject(run);
                        follower.Shows(tail);
                    }
                }
                Thread.Sleep(TypeRest);
            }
        }
        finally { timeEndPeriod(1); }
        var result = new Dictionary<string, object> { { "done", true }, { "app", front["app"] }, { "typed", typed } };
        if (ReadsDifferently(text.Substring(field))) result["differs"] = true;
        return result;
    }
}
