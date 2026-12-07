param([Parameter(Mandatory=$true)][string]$Executable,[switch]$PidsOnly,[switch]$CloseWork)
$ErrorActionPreference = 'Stop'
if ($PidsOnly) {
  $name = [IO.Path]::GetFileNameWithoutExtension($Executable)
  ConvertTo-Json -InputObject @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object Path -EQ $Executable | Select-Object -ExpandProperty Id) -Compress
  return
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class NativeWindowAudit {
  private delegate bool Callback(IntPtr window, IntPtr context);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr context);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("shell32.dll")] private static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, out IPropertyStore store);
  [DllImport("ole32.dll")] private static extern int PropVariantClear(ref Value value);
  [StructLayout(LayoutKind.Sequential, Pack=4)] private struct Key { public Guid Format; public uint Id; }
  [StructLayout(LayoutKind.Explicit, Size=24)] private struct Value {
    [FieldOffset(0)] public ushort Type;
    [FieldOffset(8)] public IntPtr String;
  }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out Key key);
    [PreserveSig] int GetValue(ref Key key, out Value value);
  }
  public class Entry { public uint Pid {get;set;} public string Title {get;set;} public string AppId {get;set;} }
  public static Entry[] Read(string exe, bool closeWork) {
    var results = new List<Entry>();
    var owners = new HashSet<uint>();
    foreach (Process p in Process.GetProcessesByName(System.IO.Path.GetFileNameWithoutExtension(exe))) {
      try { if (String.Equals(exe, p.MainModule.FileName, StringComparison.OrdinalIgnoreCase)) owners.Add((uint)p.Id); }
      catch {}
      finally { p.Dispose(); }
    }
    EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if (!owners.Contains(pid) || !IsWindowVisible(hwnd)) return true;
      var text = new StringBuilder(512);
      if (GetWindowText(hwnd, text, text.Capacity) == 0) return true;
      string appId = null;
      var iid = typeof(IPropertyStore).GUID;
      IPropertyStore store;
      if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) == 0) {
        var key = new Key { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
        Value value;
        try {
          if (store.GetValue(ref key, out value) == 0) {
            try { if (value.Type == 31) appId = Marshal.PtrToStringUni(value.String); }
            finally { PropVariantClear(ref value); }
          }
        } finally { Marshal.ReleaseComObject(store); }
      }
      results.Add(new Entry { Pid = pid, Title = text.ToString(), AppId = appId });
      if (closeWork && appId == "local.claude-workspace")
        PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return results.ToArray();
  }
}
'@
ConvertTo-Json -InputObject @([NativeWindowAudit]::Read($Executable, [bool]$CloseWork)) -Compress
