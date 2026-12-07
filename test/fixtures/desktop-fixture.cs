// A plain window for the computer-use tests (test/computer-helper.test.cjs): a few controls on the
// left, its own colour everywhere else. Arguments: title colour x y width height [unaware].
// Prints "ready <hwnd>" once shown. Per-monitor DPI aware unless "unaware" is given.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static class DesktopFixture
{
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length < 7 || args[6] != "unaware")
        {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
        }
        Application.EnableVisualStyles();
        var form = new Form
        {
            Text = args[0], BackColor = ColorTranslator.FromHtml(args[1]), StartPosition = FormStartPosition.Manual,
            Location = new Point(Int32.Parse(args[2]), Int32.Parse(args[3])), Size = new Size(Int32.Parse(args[4]), Int32.Parse(args[5])),
            TopMost = true, ShowInTaskbar = true,
        };
        var panel = new Panel { Location = new Point(0, 0), Size = new Size(190, 230), BackColor = Color.White };
        var button = new Button { Text = "Fixture action", Location = new Point(10, 10), Width = 150, Height = 30 };
        var check = new CheckBox { Text = "Fixture check", Checked = true, Location = new Point(10, 48), Width = 150 };
        var note = new TextBox { Text = "Fixture text", Location = new Point(10, 80), Width = 160, AccessibleName = "Fixture note" };
        var secret = new TextBox { Text = "secret-value", UseSystemPasswordChar = true, Location = new Point(10, 112), Width = 160, AccessibleName = "Fixture password" };
        var list = new ListBox { Location = new Point(10, 144), Width = 160, Height = 60, AccessibleName = "Fixture list" };
        list.Items.AddRange(new object[] { "Alpha", "Beta" });
        list.SelectedIndex = 1;
        button.Click += (sender, e) => { Console.Out.WriteLine("clicked"); Console.Out.Flush(); };
        panel.Controls.AddRange(new Control[] { button, check, note, secret, list });
        form.Controls.Add(panel);
        form.Shown += (sender, e) => { Console.Out.WriteLine("ready " + form.Handle.ToInt64()); Console.Out.Flush(); };
        Application.Run(form);
    }
}
