using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[ComImport, Guid("DFD3B6B5-C10C-4BE9-85F6-A66969F402F6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IExplorerBrowser {
    void Initialize(IntPtr parent, ref Bounds bounds, IntPtr settings);
    void Destroy();
    void SetRect(IntPtr defer, Bounds bounds);
    void SetPropertyBag([MarshalAs(UnmanagedType.LPWStr)] string name);
    void SetEmptyText([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFolderSettings(IntPtr settings);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint flags);
    void GetOptions(out uint flags);
    void BrowseToIDList(IntPtr pidl, uint flags);
    void BrowseToObject(IntPtr obj, uint flags);
    void FillFromObject(IntPtr obj, int flags);
    void RemoveAll();
    void GetCurrentView(ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellView view);
}

[ComImport, Guid("000214E3-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellView {
    void GetWindow(out IntPtr hwnd);
    void ContextSensitiveHelp(bool enter);
    void TranslateAccelerator(IntPtr msg);
    void EnableModeless(bool enable);
    void UIActivate(uint state);
    void Refresh();
}

[StructLayout(LayoutKind.Sequential)]
struct Bounds { public int Left, Top, Right, Bottom; }

sealed partial class PhonePane : Form {
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SetWindowLongPtrW(IntPtr hwnd,int index,IntPtr value);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd,ref Point pt);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Bounds bounds);
    [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr hwnd, int x, int y, int w, int h, bool paint);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    [DllImport("shell32.dll", PreserveSig=false)] static extern void SHGetIDListFromObject([MarshalAs(UnmanagedType.IUnknown)] object item, out IntPtr pidl);
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out uint dev, string id, uint flags);
    [DllImport("cfgmgr32.dll")] static extern int CM_Get_Parent(out uint parent, uint dev, uint flags);
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)] static extern int CM_Get_Device_IDW(uint dev, StringBuilder id, int size, uint flags);

    static string Env(string key) { return Environment.GetEnvironmentVariable("RF_" + key); }
    readonly IntPtr parent = new IntPtr(long.Parse(Env("HWND")));
    volatile int slotWidth = int.Parse(Env("LEFT"));
    readonly Panel files = new Panel { Dock = DockStyle.Fill };
    readonly Panel phone = new Panel { Dock = DockStyle.Fill, BackColor = SystemColors.WindowText };
    readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = SystemColors.Window };
    readonly Timer timer = new Timer { Interval = 100 };
    IExplorerBrowser browser;
    Process mirror;
    IntPtr screen;
    string instance;
    ProcessStartInfo mirrorStart;
    bool resumeMirror;
    string activeSerial;
    int ticks;

    // Clicking a toolbar command after interacting with scrcpy must also activate it.
    sealed class PhoneToolbar : ToolStrip {
        protected override void WndProc(ref Message m) {
            base.WndProc(ref m);
            if (m.Msg == 0x21 && m.Result == (IntPtr)2) m.Result = (IntPtr)1;
        }
    }
    readonly ToolStrip bar = new PhoneToolbar { GripStyle = ToolStripGripStyle.Hidden };

    PhonePane() {
        Text=Env("NAME")+" - R-file";
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-10000,-10000);
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        bar.Items.Add("←", null, (s,e) => Browse(0x4000));
        bar.Items.Add("→", null, (s,e) => Browse(0x8000));
        bar.Items.Add("↑", null, (s,e) => Browse(0x2000));
        bar.Items.Add("↻", null, (s,e) => {
            if (browser == null) return;
            var iid = typeof(IShellView).GUID;
            IShellView view = null;
            try { browser.GetCurrentView(ref iid, out view); view.Refresh(); }
            catch (COMException) { System.Media.SystemSounds.Beep.Play(); }
            finally { if (view != null) Marshal.ReleaseComObject(view); }
        });
        bar.Items.Add(new ToolStripLabel(Env("NAME")));
        bar.Items.Add(new ToolStripButton("✕", null, (s,e) => Close()) { Alignment = ToolStripItemAlignment.Right });
        status.Text = Env("NAME")+" …";
        phone.Controls.Add(status);
        Controls.Add(files);
        Controls.Add(phone);
        Controls.Add(bar);
        files.Resize += (s,e) => {
            Bounds rect;
            if (browser != null && GetClientRect(files.Handle, out rect)) browser.SetRect(IntPtr.Zero, rect);
        };
        phone.Resize += (s,e) => FitScreen();
        timer.Tick += (s,e) => UpdatePane();
    }

    void Browse(uint flag) {
        try { if (browser != null) browser.BrowseToIDList(IntPtr.Zero, flag); }
        catch (COMException) { System.Media.SystemSounds.Beep.Play(); }
    }

    static void Embed(IntPtr child, IntPtr host) {
        SetWindowLong(child, -16, (GetWindowLong(child,-16) & ~unchecked((int)0x80CF0000)) | 0x46000000);
        SetParent(child, host);
    }

    void FitScreen() {
        if (screen != IntPtr.Zero) MoveWindow(screen,0,0,phone.Width,phone.Height,true);
    }

    void UpdatePane() {
        Bounds r;
        if (!GetClientRect(parent,out r)) { Close(); return; }
        uint dev;
        if (++ticks % 10 == 0 && instance != null && CM_Locate_DevNodeW(out dev,instance,0)!=0) { Close(); return; }
        var inset = Math.Max(0, r.Right - slotWidth);
        var pt = new Point(inset,0);
        if (IsIconic(parent) || !IsWindowVisible(parent)) {
            if (Visible) Hide();
            if (mirror != null) {
                resumeMirror = true;
                StopMirror();
            }
            return;
        }
        if (!Visible) Show();
        if (resumeMirror) {
            resumeMirror = false;
            StartMirror();
        }
        ClientToScreen(parent,ref pt);
        if (r.Right > inset && r.Bottom > 0 && (Left != pt.X || Top != pt.Y || Width != r.Right-inset || Height != r.Bottom)) {
            MoveWindow(Handle,pt.X,pt.Y,r.Right-inset,r.Bottom,true);
            FitScreen();
        }
        if (mirror == null) return;
        if (mirror.HasExited) {
            mirror.Dispose();
            mirror = null;
            screen = IntPtr.Zero;
            status.Text = Env("HELP");
            status.Show();
        } else if (screen == IntPtr.Zero) {
            mirror.Refresh();
            screen = mirror.MainWindowHandle;
            if (screen != IntPtr.Zero) {
                Embed(screen,phone.Handle);
                status.Hide();
                FitScreen();
            } else if (ticks > 200) {
                StopMirror();
                status.Text = Env("HELP");
                status.Show();
            }
        }
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        SetWindowLongPtrW(Handle,-8,parent);
        UpdatePane();
        if(!OpenUsb()){Close();return;}
        timer.Start();
        Console.WriteLine("ready");
        System.Threading.ThreadPool.QueueUserWorkItem(delegate {
            string line;
            int width;
            while ((line=Console.ReadLine())!=null) if(int.TryParse(line,out width)&&width>0&&width<=4096) slotWidth=width;
            try { BeginInvoke(new Action(Close)); } catch (InvalidOperationException) { }
        });
    }

    bool OpenUsb() {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        object target = null;
        foreach (dynamic item in shell.NameSpace(17).Items()) {
            if ((string)item.Path != Env("ID")) continue;
            target = item;
            foreach (dynamic vol in item.GetFolder.Items()) {
                if ((string)vol.Name == Env("VOLUME")) { target = vol; break; }
            }
            break;
        }
        if (target == null) return false;
        IntPtr pidl;
        SHGetIDListFromObject(target,out pidl);
        try {
            browser = (IExplorerBrowser)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("71F96385-DDD6-48D3-A0C1-AE06E8B055FB")));
            Bounds rect;
            GetClientRect(files.Handle,out rect);
            browser.Initialize(files.Handle,ref rect,IntPtr.Zero);
            browser.SetOptions(0x80);
            browser.BrowseToIDList(pidl,0);
        } finally { Marshal.FreeCoTaskMem(pidl); }
        var match = Regex.Match(Env("ID"),@"usb#[^#]+#[^#]+",RegexOptions.IgnoreCase);
        uint node, usb;
        var id = new StringBuilder(512);
        if (match.Success && CM_Locate_DevNodeW(out node,match.Value.Replace('#','\\'),0)==0) {
            instance = match.Value.Replace('#','\\');
            if (CM_Get_Parent(out usb,node,0)==0 && CM_Get_Device_IDW(usb,id,id.Capacity,0)==0) {
                string serial = Path.GetFileName(id.ToString());
                if (Regex.IsMatch(serial,@"^[A-Za-z0-9_-]{4,128}$")) {
                    var dir = AppDomain.CurrentDomain.BaseDirectory;
                    var adb = Path.Combine(dir,"adb.exe");
                    using (var list = Process.Start(new ProcessStartInfo(adb,"devices") {
                        WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true
                    })) {
                        if (!list.WaitForExit(5000)) { list.Kill(); return true; }
                        foreach (string line in list.StandardOutput.ReadToEnd().Split('\n')) {
                            string candidate = line.Split('\t')[0];
                            if (string.Equals(candidate,serial,StringComparison.OrdinalIgnoreCase)) {
                                serial = candidate;
                                break;
                            }
                        }
                    }
                    ConnectDevice(serial);

                }
            }
        }
        if (mirror == null) phone.Hide();
        else {
            files.Hide();
            for(int i=0;i<4;i++)bar.Items[i].Visible=false;
            bar.Items.Insert(0,new ToolStripButton("USB",null,(s,e)=>{
              if(files.Visible){files.Hide();phone.Show();}
              else {phone.Hide();files.Show();}
              for(int i=1;i<=4;i++)bar.Items[i].Visible=files.Visible && browser!=null;
            }));
        }
        return true;
    }

    void ConnectDevice(string serial) {
        var dir=AppDomain.CurrentDomain.BaseDirectory;
        var adb=Path.Combine(dir,"adb.exe");
        activeSerial=serial;
        storage=new PhoneStorage(serial);
        if(browser!=null)bar.Items.Add("⇄ "+ui["sync"],null,(s,e)=>{((ToolStripItem)s).Visible=false;phone.Hide();files.Show();ShowStorage();});
        var targetArgs = "-s " + serial + " shell ";
        using (var check = Process.Start(new ProcessStartInfo(adb,targetArgs+"pm path com.rclone.manager") {
            WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true
        })) {
            if (!check.WaitForExit(3000)) check.Kill();
            else if (check.ExitCode == 0 && check.StandardOutput.ReadToEnd().StartsWith("package:")) {
                bar.Items.Add(new ToolStripSeparator());
                bar.Items.Add(Env("OPEN"),null,(s,args) => {
                    Process.Start(new ProcessStartInfo(adb,targetArgs+"am start -n com.rclone.manager/.MainActivity") {
                        WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true
                    }).Dispose();
                });
                bar.Items.Add(Env("SEND"),null,(s,args) => {
                    Console.WriteLine("send");
                    Close();
                });
            }
        }
        mirrorStart = new ProcessStartInfo(Path.Combine(dir,"scrcpy.exe"),
            "--serial="+serial+" --no-audio --no-clipboard-autosync --max-size=1024 --max-fps=24 --video-bit-rate=3M --window-borderless --no-window-aspect-ratio-lock --window-x=-10000 --window-y=-10000") {
            WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true
        };
        mirrorStart.EnvironmentVariables["ADB"] = adb;
        StartMirror();
    }

    void StartMirror() {
        ticks = 0;
        status.Text = Env("NAME")+" …";
        status.Show();
        mirror = Process.Start(mirrorStart);
        mirror.BeginOutputReadLine();
    }

    void StopMirror() {
        if (mirror != null) {
            if (screen != IntPtr.Zero) PostMessage(screen,16,IntPtr.Zero,IntPtr.Zero);
            try { if (!mirror.WaitForExit(800)) mirror.Kill(); }
            catch (InvalidOperationException) { }
            mirror.Dispose();
            mirror = null;
            screen = IntPtr.Zero;
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        timer.Stop();
        if(syncing!=null)syncing.Cancel();
        StopMirror();
        if (browser != null) browser.Destroy();
        base.OnFormClosed(e);
    }

    [STAThread] static void Main() {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        try { Application.Run(new PhonePane()); }
        catch (Exception ex) { Console.Error.WriteLine(ex); Environment.ExitCode=1; }
    }
}
