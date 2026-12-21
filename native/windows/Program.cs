using System;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class NativeBrowser : Form
{
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly TextBox address = new TextBox { Dock = DockStyle.Fill, ReadOnly = true, BackColor = Color.White };
    readonly Button back = new Button { Text = "后退", Dock = DockStyle.Fill };
    readonly Button reload = new Button { Text = "刷新", Dock = DockStyle.Fill };
    readonly Label status = new Label { Dock = DockStyle.Bottom, Height = 34, TextAlign = ContentAlignment.MiddleLeft };
    const string Info = "  独立浏览窗口 · 密码由 WebView2 管理。登录状态与下载标签页分开。";
    static bool Secure(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo.Length == 0;

    NativeBrowser()
    {
        Text = "CourseNeedMe · 原生浏览";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Microsoft YaHei UI", 10);
        Size = new Size(1150, 820);
        MinimumSize = new Size(660, 480);
        StartPosition = FormStartPosition.CenterScreen;
        var bar = new TableLayoutPanel { ColumnCount = 3, RowCount = 1, Dock = DockStyle.Top, Height = 48, Padding = new Padding(6) };
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 80));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 80));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bar.Controls.Add(back);
        bar.Controls.Add(reload);
        bar.Controls.Add(address);
        Controls.Add(view);
        Controls.Add(bar);
        Controls.Add(status);
        back.Enabled = reload.Enabled = false;
        status.Text = "  正在启动 WebView2…";
        back.Click += (_, e) => view.GoBack();
        reload.Click += (_, e) => view.Reload();
    }

    async void Start(string url, bool check)
    {
        try {
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CourseNeedMe", check ? "NativeCheck" : "NativeProfile");
            var options = new CoreWebView2EnvironmentOptions();
            var proxy = Environment.GetEnvironmentVariable("CNM_LOCAL_PROXY") ?? "";
            var bypass = Environment.GetEnvironmentVariable("CNM_BYPASS") ?? "";
            if (Regex.IsMatch(proxy, @"^127\.0\.0\.1:\d+$") && Regex.IsMatch(bypass, @"^[a-zA-Z0-9.*<>:;,/_-]+$"))
                options.AdditionalBrowserArguments = "--proxy-server=" + proxy + " --proxy-bypass-list=" + bypass;
            var env = await CoreWebView2Environment.CreateAsync(null, folder, options);
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = true;
            core.Settings.IsGeneralAutofillEnabled = false;
            if (!core.Settings.IsPasswordAutosaveEnabled) throw new InvalidOperationException();
            if (check) {
                core.NavigationCompleted += (_, e) => {
                    Environment.ExitCode = e.IsSuccess && core.Settings.IsPasswordAutosaveEnabled &&
                        !core.Settings.IsGeneralAutofillEnabled ? 0 : 4;
                    Close();
                };
                core.NavigateToString("<!doctype html><title>Offline runtime check</title><p>Ready</p>");
                return;
            }
            core.NavigationStarting += (_, e) => {
                if (!Secure(e.Uri)) {
                    e.Cancel = true;
                    status.Text = "  此窗口只允许 HTTPS 网站";
                }
            };
            core.SourceChanged += (_, e) => {
                address.Text = core.Source;
                address.Select(0, 0);
            };
            core.HistoryChanged += (_, e) => back.Enabled = core.CanGoBack;
            core.NavigationCompleted += (_, e) => {
                status.Text = e.IsSuccess ? Info : "  页面未加载完成 · " + e.WebErrorStatus;
            };
            core.NewWindowRequested += (_, e) => {
                e.Handled = true;
                if (e.IsUserInitiated && Secure(e.Uri)) core.Navigate(e.Uri);
            };
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            reload.Enabled = true;
            status.Text = Info;
            core.Navigate(url);
        } catch {
            Environment.ExitCode = 2;
            if (!check) MessageBox.Show("无法启动原生浏览，请检查 Microsoft Edge WebView2 运行时。", Text);
            Close();
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool check = args.Length == 1 && args[0] == "--self-test";
        string url = check ? "" : Console.ReadLine();
        if (!check && !Secure(url)) return 1;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var browser = new NativeBrowser()) {
            if (check) {
                Environment.ExitCode = 3;
                browser.Opacity = 0;
                browser.ShowInTaskbar = false;
            }
            browser.Shown += (_, e) => browser.Start(url, check);
            Application.Run(browser);
        }
        return Environment.ExitCode;
    }
}
