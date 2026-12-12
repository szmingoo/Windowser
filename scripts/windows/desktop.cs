using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class WindowserDesktop {
    private delegate bool EnumCallback(IntPtr h, IntPtr state);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr h, int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint other, bool enabled);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr h, ref Point p);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] private static extern IntPtr ChildWindowFromPointEx(IntPtr h, Point p, uint flags);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(IntPtr h, ref Point p);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr h, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern int GetWindowLongW(IntPtr h, int index);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendEditText(IntPtr h, uint message, IntPtr wParam, string text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, int data, UIntPtr extra);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
    public static void EnableDpi() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

    public sealed class Target {
        public long handle; public int pid; public string title, path, started;
    }
    public sealed class Control {
        public string id, name, kind, description, resource;
        public bool enabled, clickable;
        public int[] box;
    }
    private static string Title(IntPtr h) {
        var title = new StringBuilder(1024);
        GetWindowText(h, title, title.Capacity);
        return title.ToString();
    }
    public static Target[] Windows() {
        var windows = new List<Target>();
        EnumWindows(delegate(IntPtr h, IntPtr ignored) {
            if (!IsWindowVisible(h)) return true;
            int cloaked;
            if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
            string title = Title(h);
            if (String.IsNullOrWhiteSpace(title)) return true;
            int pid;
            GetWindowThreadProcessId(h, out pid);
            try {
                using (Process process = Process.GetProcessById(pid)) {
                    windows.Add(new Target { handle = h.ToInt64(), pid = pid, title = title, path = process.MainModule.FileName,
                        started = process.StartTime.ToUniversalTime().Ticks.ToString() });
                }
            } catch (Exception) {}
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
    private static IntPtr Validate(long value, int pid, string started, bool focus) {
        var h = new IntPtr(value);
        int actual;
        if (GetWindowThreadProcessId(h, out actual) == 0 || actual != pid || !IsWindowVisible(h))
            throw new InvalidOperationException("目标窗口已关闭，请重新选择。");
        using (var process = Process.GetProcessById(pid)) {
            if (process.StartTime.ToUniversalTime().Ticks.ToString() != started)
                throw new InvalidOperationException("窗口关联的进程已变化，请重新选择。");
        }
        if (focus && GetForegroundWindow() != h) {
            if (IsIconic(h)) ShowWindowAsync(h, 9);
            if (!SetForegroundWindow(h)) {
                int ignored;
                uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
                uint caller = GetCurrentThreadId();
                if (foreground != 0 && caller != foreground && AttachThreadInput(caller, foreground, true)) {
                    try { SetForegroundWindow(h); }
                    finally { AttachThreadInput(caller, foreground, false); }
                }
            }
            for (int i = 0; i < 15 && GetForegroundWindow() != h; i++) Thread.Sleep(65);
            if (GetForegroundWindow() != h) throw new InvalidOperationException("无法激活目标窗口，请从任务栏切换到应用后重试。");
            Thread.Sleep(180);
        }
        return h;
    }
    private static Rectangle ClientArea(IntPtr h) {
        Rect r;
        var p = new Point();
        if (!GetClientRect(h, out r) || !ClientToScreen(h, ref p) || r.Right <= 0 || r.Bottom <= 0)
            throw new InvalidOperationException("无法读取目标窗口的客户区。");
        return new Rectangle(p.X, p.Y, r.Right, r.Bottom);
    }
    private static void Restore(IntPtr h) {
        if (!IsIconic(h)) return;
        ShowWindowAsync(h, 9);
        for (int i = 0; i < 12 && IsIconic(h); i++) Thread.Sleep(50);
        if (IsIconic(h)) throw new InvalidOperationException("请先恢复已最小化的目标窗口。");
    }
    public static int[] Capture(long value, int pid, string started, string file) {
        var h = Validate(value, pid, started, false);
        Restore(h);
        var bounds = ClientArea(h);
        if (bounds.Width > 8192 || bounds.Height > 8192 || (long)bounds.Width * bounds.Height > 32000000)
            throw new InvalidOperationException("目标窗口尺寸过大，请缩小窗口后重试。");
        using (var image = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(image)) {
                var screen = new Rectangle(GetSystemMetrics(76),GetSystemMetrics(77),GetSystemMetrics(78),GetSystemMetrics(79));
                bool rendered = false;
                if (GetForegroundWindow() == h && screen.Contains(bounds) &&
                    AtTarget(h, At(bounds, 0.5, 0.5)) && AtTarget(h, At(bounds, 0.01, 0.01)) && AtTarget(h, At(bounds, 0.99, 0.99))) {
                    graphics.CopyFromScreen(bounds.Location, System.Drawing.Point.Empty, bounds.Size);
                    rendered = GetForegroundWindow() == h;
                }
                if (!rendered) {
                    IntPtr context = graphics.GetHdc();
                    try { rendered = PrintWindow(h, context, 3); }
                    finally { graphics.ReleaseHdc(context); }
                }
                if (!rendered) throw new InvalidOperationException("无法读取窗口像素。请将目标窗口完整移入桌面前台后重试。");
            }
            image.Save(file, ImageFormat.Png);
        }
        return new[] { bounds.Width,bounds.Height };
    }

    private static List<AutomationElement> Elements(IntPtr h) {
        var result = new List<AutomationElement>();
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(AutomationElement.FromHandle(h));
        var walker = TreeWalker.ControlViewWalker;
        while (queue.Count > 0 && result.Count < 550) {
            var current = queue.Dequeue();
            if (current == null) continue;
            result.Add(current);
            try {
                for (var item = walker.GetFirstChild(current); item != null && result.Count + queue.Count < 550; item = walker.GetNextSibling(item))
                    queue.Enqueue(item);
            } catch (ElementNotAvailableException) {}
        }
        return result;
    }
    public static Control[] Inspect(long value, int pid, string started, bool focus) {
        var h = Validate(value, pid, started, focus);
        var bounds = ClientArea(h);
        var result = new List<Control>();
        foreach (var element in Elements(h)) {
            try {
                var p = element.Current;
                var box = p.BoundingRectangle;
                if (p.IsOffscreen || box.IsEmpty || p.IsPassword) continue;
                object pattern;
                result.Add(new Control {
                    id = result.Count.ToString(), name = p.Name, description = p.HelpText,
                    resource = p.AutomationId, kind = p.ControlType.ProgrammaticName.Replace("ControlType.",""),
                    enabled = p.IsEnabled, clickable = element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern),
                    box = new[] { (int)box.Left - bounds.Left, (int)box.Top - bounds.Top, (int)box.Right - bounds.Left, (int)box.Bottom - bounds.Top }
                });
            } catch (ElementNotAvailableException) {}
        }
        return result.ToArray();
    }
    private static bool AtTarget(IntPtr h, Point p) {
        var atPoint = WindowFromPoint(p);
        return atPoint == h || IsChild(h, atPoint);
    }
    private static void MoveInside(IntPtr h, Point p) {
        if (GetForegroundWindow() != h || !AtTarget(h, p))
            throw new InvalidOperationException("点击位置被遮挡，或目标窗口已失去焦点。");
        if (!SetCursorPos(p.X, p.Y)) throw new InvalidOperationException("无法移动鼠标。");
    }
    private static Point At(Rectangle bounds, double x, double y) {
        return new Point { X = bounds.Left + (int)(x * (bounds.Width - 1)), Y = bounds.Top + (int)(y * (bounds.Height - 1)) };
    }
    private static Point InClient(IntPtr h, Point point) {
        if (!ScreenToClient(h, ref point)) throw new InvalidOperationException("无法定位目标控件。");
        return point;
    }
    private static IntPtr ChildAt(IntPtr root, Point point, int pid) {
        var h = root;
        for (int i = 0; i < 32; i++) {
            IntPtr child = ChildWindowFromPointEx(h, InClient(h, point), 7);
            int owner;
            if (child == IntPtr.Zero || child == h || GetWindowThreadProcessId(child, out owner) == 0 || owner != pid) break;
            h = child;
        }
        return h;
    }
    private static IntPtr Pack(Point p) {
        return new IntPtr(unchecked((p.Y << 16) | (p.X & 0xffff)));
    }
    private static void PostMouse(IntPtr h, uint message, int state, Point point) {
        if (!PostMessage(h, message, new IntPtr(state), Pack(point)))
            throw new InvalidOperationException("目标权限或窗口类型不支持后台坐标操作。请保持目标窗口在前台。");
    }
    private static bool ClickNativeButton(IntPtr root, IntPtr button) {
        var name = new StringBuilder(128);
        if (button == IntPtr.Zero || !IsChild(root, button) || GetClassName(button, name, name.Capacity) == 0 ||
            !(String.Equals(name.ToString(), "Button", StringComparison.OrdinalIgnoreCase) ||
            name.ToString().StartsWith("WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase))) return false;
        IntPtr result;
        return SendMessageTimeout(button, 0x00F5, IntPtr.Zero, IntPtr.Zero, 2, 1200, out result) != IntPtr.Zero;
    }

    private static void BackgroundGesture(IntPtr root, int pid, Rectangle bounds, string kind, double x, double y, double toX, double toY, int delta) {
        var origin = At(bounds, x, y);
        var child = ChildAt(root, origin, pid);
        var point = InClient(child, origin);
        PostMouse(child, 0x0200, 0, point);
        if (kind == "scroll") { PostMouse(child, 0x020A, delta << 16, origin); return; }
        PostMouse(child, 0x0201, 1, point);
        try {
            if (kind == "hold") Thread.Sleep(600);
            if (kind == "drag") for (int i = 1; i <= 12; i++) {
                point = InClient(child, At(bounds, x + (toX - x) * i / 12, y + (toY - y) * i / 12));
                PostMouse(child, 0x0200, 1, point);
                Thread.Sleep(20);
            }
        } finally { PostMouse(child, 0x0202, 0, point); }
        Thread.Sleep(120);
    }

    private static bool IsNativeEdit(IntPtr root, IntPtr control) {
        var className = new StringBuilder(128);
        return control != IntPtr.Zero && IsChild(root, control) && GetClassName(control, className, className.Capacity) != 0 &&
            (String.Equals(className.ToString(), "Edit", StringComparison.OrdinalIgnoreCase) ||
             className.ToString().StartsWith("WindowsForms10.EDIT.", StringComparison.OrdinalIgnoreCase));
    }

    private static void WriteEdit(IntPtr root, AutomationElement edit, string text, bool password) {
        object valuePattern;
        if (edit.TryGetCurrentPattern(ValuePattern.Pattern, out valuePattern)) {
            var editor = (ValuePattern)valuePattern;
            if (editor.Current.IsReadOnly) throw new InvalidOperationException("目标输入框为只读。");
            try { editor.SetValue(text); return; }
            catch (InvalidOperationException) { /* Try a standard Win32 edit control below. */ }
            catch (UnauthorizedAccessException) { if (!password) throw; }
        }
        var control = new IntPtr(edit.Current.NativeWindowHandle);
        if (!IsNativeEdit(root, control))
            throw new InvalidOperationException("该输入框不支持可写的 Windows 文本操作。");
        var style = GetWindowLongW(control, -16);
        if ((style & 0x0800) != 0 || ((style & 0x0020) != 0) != password)
            throw new InvalidOperationException("该输入框不支持可写的 Windows 文本操作。");
        IntPtr result;
        if (SendEditText(control, 0x000C, IntPtr.Zero, text, 2, 1200, out result) == IntPtr.Zero || result == IntPtr.Zero)
            throw new InvalidOperationException("该输入框拒绝设置文本。");
    }

    private static void InvokeButton(IntPtr root, AutomationElement button) {
        try { ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); }
        catch (InvalidOperationException) {
            if (!ClickNativeButton(root, new IntPtr(button.Current.NativeWindowHandle))) throw;
        }
    }

    private static List<AutomationElement> VisibleLoginControls(IntPtr root, int pid) {
        var result = new List<AutomationElement>();
        foreach (var element in Elements(root)) {
            try {
                var p = element.Current;
                if (p.ProcessId == pid && !p.IsOffscreen && !p.BoundingRectangle.IsEmpty) result.Add(element);
            } catch (ElementNotAvailableException) {}
        }
        return result;
    }

    private static string LoginKey(string value) {
        return System.Text.RegularExpressions.Regex.Replace(value ?? "", @"[^\p{L}\p{N}]", "").ToLowerInvariant();
    }

    private static bool HasLoginName(AutomationElement.AutomationElementInformation p, string[] names) {
        var name = LoginKey(p.Name);
        var id = LoginKey(p.AutomationId);
        return Array.Exists(names, item => name == item || id == item || id == "btn" + item || id == "txt" + item ||
            id == item + "button" || id == item + "textbox" || id == item + "input");
    }

    private static readonly string[] LoginActions = { "登录", "登入", "登陆", "立即登录", "登入帳號", "login", "logon", "signin" };
    private static readonly string[] LoginAccounts = { "账号", "帐号", "账户", "用户名", "邮箱", "电子邮箱", "手机号", "帳號", "使用者名稱",
        "account", "accountname", "username", "userid", "user", "email", "emailaddress", "loginname", "identifier" };
    private static readonly string[] LoginChallenges = { "验证码", "驗證碼", "安全码", "verificationcode", "securitycode", "onetimecode", "otp", "mfa", "2fa" };

    private static bool IsLoginPassword(IntPtr root, AutomationElement.AutomationElementInformation p) {
        if (p.IsPassword) return true;
        if (p.ControlType != ControlType.Edit) return false;
        var handle = new IntPtr(p.NativeWindowHandle);
        return IsNativeEdit(root, handle) && (GetWindowLongW(handle, -16) & 0x0020) != 0;
    }

    public static void ExplorationLogin(long value, int pid, string started, string username, string password) {
        var root = Validate(value, pid, started, false);
        Restore(root);
        SetForegroundWindow(root);
        string missing = "";
        for (int attempt = 0; attempt < 16; attempt++) {
            var fields = new List<AutomationElement>();
            var accounts = new List<AutomationElement>();
            var passwords = new List<AutomationElement>();
            var buttons = new List<AutomationElement>();
            try {
                foreach (var element in VisibleLoginControls(root, pid)) {
                    var p = element.Current;
                    if (IsLoginPassword(root, p)) { if (p.IsEnabled) passwords.Add(element); }
                    else if (p.ControlType == ControlType.Edit && p.IsEnabled && !HasLoginName(p, LoginChallenges)) {
                        fields.Add(element);
                        if (HasLoginName(p, LoginAccounts)) accounts.Add(element);
                    }
                    object pattern;
                    if (HasLoginName(p, LoginActions) && element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) buttons.Add(element);
                }
            } catch (ElementNotAvailableException) {
                missing = "登录界面仍在变化，无法定位登录控件。";
                Thread.Sleep(250);
                continue;
            }
            if (accounts.Count == 0 && fields.Count == 1) accounts = fields;
            if (passwords.Count != 1) missing = "目标窗口需要有一个可识别的密码输入框。请切换到登录页。";
            else if (accounts.Count != 1) missing = "找不到唯一的账号输入框。请切换到目标应用的登录页。";
            else if (buttons.Count != 1) missing = "找不到唯一可操作的登录按钮。请切换到目标应用的登录页。";
            else {
                try {
                    WriteEdit(root, accounts[0], username, false);
                    WriteEdit(root, passwords[0], password, true);
                    if (!buttons[0].Current.IsEnabled) throw new InvalidOperationException();
                } catch (ElementNotAvailableException) {
                    missing = "登录界面仍在变化，无法填写登录表单。";
                    Thread.Sleep(250);
                    continue;
                } catch (Exception) {
                    throw new InvalidOperationException("无法填写目标应用的登录表单。请检查登录控件是否可操作。");
                }
                try {
                    InvokeButton(root, buttons[0]);
                } catch (Exception) {
                    throw new InvalidOperationException("无法提交目标应用的登录表单。请检查登录按钮是否可操作。");
                }
                return;
            }
            Thread.Sleep(250);
        }
        throw new InvalidOperationException(missing);
    }

    public static bool ExplorationLoginReady(long value, int pid, string started, string successControl) {
        var root = Validate(value, pid, started, false);
        try {
            var visible = VisibleLoginControls(root, pid);
            var useMarker = !String.IsNullOrWhiteSpace(successControl);
            bool found = !useMarker && visible.Count > 1;
            foreach (var element in visible) {
                var p = element.Current;
                if (IsLoginPassword(root, p) || (p.ControlType == ControlType.Edit && HasLoginName(p, LoginChallenges))) return false;
                if (!useMarker) {
                    object pattern;
                    if (HasLoginName(p, LoginActions) && element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
                } else if (String.Equals(p.Name, successControl, StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(p.AutomationId, successControl, StringComparison.OrdinalIgnoreCase)) found = true;
            }
            return found;
        } catch (ElementNotAvailableException) { return false; }
    }

    public static void Action(long value, int pid, string started, string kind, string text, string selector, double x, double y, double toX, double toY, int delta) {
        var h = Validate(value, pid, started, kind == "text" && String.IsNullOrWhiteSpace(selector));
        if (kind == "invoke" || kind == "assert" || kind == "text") {
            if (kind == "text") {
                AutomationElement edit = AutomationElement.FocusedElement;
                if (!String.IsNullOrWhiteSpace(selector)) {
                    var inputs = Elements(h).FindAll(item => {
                        try {
                            object pattern;
                            return !item.Current.IsOffscreen && !item.Current.IsPassword && item.Current.IsEnabled &&
                                (String.Equals(item.Current.Name, selector, StringComparison.OrdinalIgnoreCase) ||
                                 String.Equals(item.Current.AutomationId, selector, StringComparison.OrdinalIgnoreCase)) &&
                                (item.Current.ControlType == ControlType.Edit || item.TryGetCurrentPattern(ValuePattern.Pattern, out pattern));
                        } catch (ElementNotAvailableException) { return false; }
                    });
                    if (inputs.Count != 1) throw new InvalidOperationException("找不到唯一可编辑的输入框：" + selector);
                    edit = inputs[0];
                }
                if (edit == null || edit.Current.IsPassword || !edit.Current.IsEnabled || edit.Current.ProcessId != pid)
                    throw new InvalidOperationException("请选择窗口内可编辑的文本框。");
                if (String.IsNullOrWhiteSpace(selector) && GetForegroundWindow() != h)
                    throw new InvalidOperationException("目标失去焦点，请填写输入框的控件名称或 Automation ID。");
                WriteEdit(h, edit, text, false);
                return;

            }
            var matches = new List<AutomationElement>();
            foreach (var e in Elements(h)) {
                try {
                    if (e.Current.IsOffscreen || e.Current.IsPassword) continue;
                    object p;
                    if ((String.Equals(e.Current.Name,text,StringComparison.OrdinalIgnoreCase) ||
                         String.Equals(e.Current.AutomationId,text,StringComparison.OrdinalIgnoreCase)) &&
                        (kind == "assert" || (e.Current.IsEnabled && e.TryGetCurrentPattern(InvokePattern.Pattern,out p)))) matches.Add(e);
                } catch (ElementNotAvailableException) {}
            }
            if (matches.Count == 0) throw new InvalidOperationException("找不到可操作或可断言的控件：" + text);
            if (kind == "assert") return;
            if (matches.Count > 1) throw new InvalidOperationException("控件名称不唯一，请使用其 Automation ID。");
            InvokeButton(h, matches[0]);
            return;
        }
        Restore(h);
        var bounds = ClientArea(h);
        var point = At(bounds, x, y);
        if (kind == "click" && ClickNativeButton(h, ChildAt(h, point, pid))) return;
        if (GetForegroundWindow() != h || !AtTarget(h, point)) {
            BackgroundGesture(h, pid, bounds, kind, x, y, toX, toY, delta);
            return;
        }
        MoveInside(h, point);
        if (kind == "scroll") { mouse_event(0x0800,0,0,delta,UIntPtr.Zero); return; }
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        try {
            if (kind == "hold") Thread.Sleep(600);
            if (kind == "drag") for (int i = 1; i <= 12; i++) {
                MoveInside(h, At(bounds, x + (toX - x) * i / 12, y + (toY - y) * i / 12));
                Thread.Sleep(20);
            }
        } finally { mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
    }
}
