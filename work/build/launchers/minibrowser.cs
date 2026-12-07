// The `minibrowser` and `mini-` commands (minibrowser.exe and mini-.exe in the install folder,
// which setup puts on PATH). Starts MiniBrowser with the terminal's process ID, then exits at once.
// MiniBrowser opens maximized and closes that terminal once it shows, as Work does for `work`
// (Work's own terminals stay). A batch file could not do this: from PowerShell it runs in a cmd
// of its own, which hides the terminal.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

static class MiniBrowserLauncher
{
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessBasicInformation
    {
        public IntPtr ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId;
    }

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref ProcessBasicInformation info, int size, out int length);

    // The process that ran this command: the terminal's shell.
    static int ParentId()
    {
        var info = new ProcessBasicInformation();
        int length;
        using (var self = Process.GetCurrentProcess())
            return NtQueryInformationProcess(self.Handle, 0, ref info, Marshal.SizeOf(info), out length) == 0
                ? info.InheritedFromUniqueProcessId.ToInt32() : 0;
    }

    static int Main()
    {
        string program = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Mini Browser.exe");
        if (!File.Exists(program))
        {
            Console.Error.WriteLine("MiniBrowser is not installed next to this command: " + program);
            return 1;
        }
        Console.WriteLine("Opening MiniBrowser...");
        var start = new ProcessStartInfo(program, "--terminal=" + ParentId()) { UseShellExecute = false };
        // MiniBrowser is a window, not a console program: keep it off this terminal.
        start.EnvironmentVariables["ELECTRON_NO_ATTACH_CONSOLE"] = "1";
        Process.Start(start).Dispose();
        return 0;
    }
}
