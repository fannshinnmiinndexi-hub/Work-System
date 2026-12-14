// Runs a command on a Windows desktop of its own, so its windows never show on the user's screen.
// Built and run by scripts/hidden-desktop.cjs: hidden-desktop.exe <desktop> <command line...>
using System; using System.Runtime.InteropServices; using System.Text;
class H {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI { public int cb; public string r; public string desktop; public string title; public int x, y, xs, ys, xc, yc, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr p, t; public int pid, tid; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopEx(string n, IntPtr a, IntPtr b, int f, uint access, IntPtr sa, uint heapKb, IntPtr r);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string a, StringBuilder c, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref SI si, out PI pi);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  static int Main(string[] args) {
    IntPtr d = CreateDesktopEx(args[0], IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero, 20480, IntPtr.Zero);
    if (d == IntPtr.Zero) { Console.Error.WriteLine("desktop: " + Marshal.GetLastWin32Error()); return 90; }
    var line = new StringBuilder(); for (int i = 1; i < args.Length; i++) { if (i > 1) line.Append(' '); line.Append(args[i].IndexOf(' ') >= 0 && args[i][0] != '"' ? "\"" + args[i] + "\"" : args[i]); }
    var si = new SI(); si.cb = Marshal.SizeOf(typeof(SI)); si.desktop = "winsta0\\" + args[0]; si.flags = 0x100; si.i = GetStdHandle(-10); si.o = GetStdHandle(-11); si.e = GetStdHandle(-12);
    PI pi; if (!CreateProcess(null, line, IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref si, out pi)) { Console.Error.WriteLine("process: " + Marshal.GetLastWin32Error()); return 91; }
    WaitForSingleObject(pi.p, 0xFFFFFFFF); int code; GetExitCodeProcess(pi.p, out code); return code;
  }
}
