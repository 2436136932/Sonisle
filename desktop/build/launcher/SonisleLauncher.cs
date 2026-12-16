// Sonisle 便携版引导器。
//
// 为什么需要它：electron-builder 的 portable 目标每次运行都要把整包解压到临时目录，
// 实测首启要 13-14 秒，且这段时间没有任何界面；用户会以为没打开而重复双击，
// 两个解压进程抢同一目录，于是"打不开"。
//
// 这里改成：第一次把内置载荷解压到 exe 同级的 Sonisle-app\，之后直接启动那个 exe。
// 第二次起启动时间就是 Electron 自己的启动时间（1-2 秒）。
// 数据仍然写在引导器 exe 所在目录（通过 PORTABLE_EXECUTABLE_DIR 传给子进程）。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    private const string PayloadResource = "payload.zip";
    private const string AppFolder = "Sonisle-app";
    private const string AppExeName = "Sonisle.exe";
    private const string MarkerName = "payload.version";

    [STAThread]
    private static int Main(string[] args)
    {
        string self = Process.GetCurrentProcess().MainModule.FileName;
        string root = Path.GetDirectoryName(self);
        string appDir = Path.Combine(root, AppFolder);
        string appExe = Path.Combine(appDir, AppExeName);
        string marker = Path.Combine(appDir, MarkerName);
        string backupDir = appDir + ".old";
        string stagingDir = appDir + ".new";
        string version = Version();

        // 上次更新若在“移走旧目录”之后、换入新目录之前被打断，先把旧目录恢复回来。
        if (!Directory.Exists(appDir) && Directory.Exists(backupDir))
        {
            try { Directory.Move(backupDir, appDir); } catch { }
        }
        if (Directory.Exists(appDir))
        {
            // 已经有一套可用的应用目录时，清理上次残留的备份/临时解压目录。
            try { if (Directory.Exists(backupDir)) Directory.Delete(backupDir, true); } catch { }
            try { if (Directory.Exists(stagingDir)) Directory.Delete(stagingDir, true); } catch { }
        }

        if (!NeedsExtract(appExe, marker, version))
        {
            return StartApp(appExe, appDir, root, args, self);
        }

        // 两个进程同时解压会互相破坏，用命名互斥量串行化。
        bool createdNew;
        using (var mutex = new Mutex(false, @"Local\SonislePortableExtract", out createdNew))
        {
            if (!mutex.WaitOne(TimeSpan.FromMinutes(10)))
            {
                // 等不到就退化为直接用已有副本（可能是另一个进程刚解好）。
                return StartApp(appExe, appDir, root, args, self);
            }
            try
            {
                // 抢到锁后重新判断：另一个进程可能已经解好了。
                if (NeedsExtract(appExe, marker, version))
                {
                    Extract(root, appDir, appExe, marker, version);
                }
            }
            finally
            {
                mutex.ReleaseMutex();
            }
        }

        return StartApp(appExe, appDir, root, args, self);
    }

    private static string Version()
    {
        try
        {
            return Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
        }
        catch
        {
            return "0.0.0";
        }
    }

    private static bool NeedsExtract(string appExe, string marker, string version)
    {
        if (!File.Exists(appExe)) return true;
        if (!File.Exists(marker)) return true;
        try
        {
            return File.ReadAllText(marker).Trim() != version;
        }
        catch
        {
            return true;
        }
    }

    /// <summary>
    /// 解压内置载荷并显示进度。失败时给出可读的原因，而不是静默退出。
    /// </summary>
    private static void Extract(string root, string appDir, string appExe, string marker, string version)
    {
        using (var splash = new SplashForm(version))
        {
            splash.Show();
            Application.DoEvents();
            try
            {
                // 新版本先完整解压到同级临时目录，成功后再切换目录。
                // 这样解压中断时旧版本还在，不会出现“旧版已删、新版不完整”的状态。
                string stagingDir = appDir + ".new";
                string backupDir = appDir + ".old";
                if (Directory.Exists(stagingDir))
                {
                    try
                    {
                        Directory.Delete(stagingDir, true);
                    }
                    catch (Exception)
                    {
                        throw new InvalidOperationException(
                            "临时解压目录被占用，请先完全退出 Sonisle 后重试。");
                    }
                }

                Directory.CreateDirectory(stagingDir);

                using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadResource))
                {
                    if (payload == null) throw new InvalidOperationException("安装包损坏：缺少内置载荷。");

                    using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
                    {
                        int total = archive.Entries.Count;
                        int done = 0;
                        long totalBytes = 0;
                        foreach (ZipArchiveEntry entry in archive.Entries) totalBytes += entry.Length;
                        try
                        {
                            long free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(root))).AvailableFreeSpace;
                            if (free < totalBytes + 32L * 1024 * 1024)
                            {
                                throw new IOException("磁盘空间不足，需要约 " +
                                    ((totalBytes + 32L * 1024 * 1024) / 1024 / 1024) + " MB 可用空间。");
                            }
                        }
                        catch (IOException) { throw; }
                        catch { /* 磁盘信息取不到时继续，由写入错误兜底 */ }

                        foreach (ZipArchiveEntry entry in archive.Entries)
                        {
                            done++;
                            string target = Path.Combine(stagingDir, entry.FullName.Replace('/', Path.DirectorySeparatorChar));

                            if (string.IsNullOrEmpty(entry.Name))
                            {
                                Directory.CreateDirectory(target);
                            }
                            else
                            {
                                string parent = Path.GetDirectoryName(target);
                                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                                entry.ExtractToFile(target, true);
                            }

                            splash.SetProgress(done * 100 / Math.Max(total, 1), done, total);
                        }
                    }
                }

                File.WriteAllText(Path.Combine(stagingDir, MarkerName), version, new UTF8Encoding(false));

                // 完整的新目录已经就绪，再替换旧目录。
                try
                {
                    if (Directory.Exists(appDir))
                    {
                        if (Directory.Exists(backupDir)) Directory.Delete(backupDir, true);
                        Directory.Move(appDir, backupDir);
                    }
                    Directory.Move(stagingDir, appDir);
                }
                catch (Exception)
                {
                    // 替换失败时把旧目录放回原位，保持可启动。
                    if (!Directory.Exists(appDir) && Directory.Exists(backupDir))
                    {
                        try { Directory.Move(backupDir, appDir); } catch { }
                    }
                    throw new InvalidOperationException(
                        "替换旧版本失败，请先完全退出 Sonisle 后重试。");
                }
                try { if (Directory.Exists(backupDir)) Directory.Delete(backupDir, true); } catch { }
            }
            catch (Exception ex)
            {
                splash.Close();
                MessageBox.Show(
                    "首次解压失败：" + ex.Message + "\r\n\r\n" +
                    "旧版本仍在原位，可以重新运行 Sonisle 再试一次。",
                    "Sonisle",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                throw;
            }
        }
    }

    /// <summary>
    /// 启动真正的应用。PORTABLE_EXECUTABLE_DIR 指向引导器所在目录，
    /// 应用据此把数据写在这里而不是 AppData。
    /// </summary>
    private static int StartApp(string appExe, string appDir, string root, string[] args, string launcherExe)
    {
        if (!File.Exists(appExe))
        {
            MessageBox.Show(
                "找不到应用主体：" + appExe + "\r\n请重新解压或重新下载。",
                "Sonisle",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        var psi = new ProcessStartInfo(appExe);
        psi.WorkingDirectory = appDir;
        psi.UseShellExecute = false;
        psi.EnvironmentVariables["PORTABLE_EXECUTABLE_DIR"] = root;
        psi.EnvironmentVariables["PORTABLE_EXECUTABLE_FILE"] = appExe;
        // 应用更新时真正要替换的是这个外层便携 exe，而不是 Sonisle-app 里的 Electron 主体。
        psi.EnvironmentVariables["SONISLE_LAUNCHER_FILE"] = launcherExe;
        if (args != null && args.Length > 0)
        {
            var sb = new StringBuilder();
            foreach (string a in args)
            {
                if (sb.Length > 0) sb.Append(' ');
                sb.Append('"').Append(a.Replace("\"", "\\\"")).Append('"');
            }
            psi.Arguments = sb.ToString();
        }

        try
        {
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("启动失败：" + ex.Message, "Sonisle", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    /// <summary>首次解压时显示的小窗口。</summary>
    private sealed class SplashForm : Form
    {
        private readonly Label _status;
        private readonly ProgressBar _bar;

        public SplashForm(string version)
        {
            Text = "Sonisle " + version;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = false;
            MinimizeBox = false;
            ClientSize = new Size(420, 132);
            BackColor = Color.FromArgb(11, 13, 18);
            ForeColor = Color.FromArgb(232, 234, 240);
            ShowInTaskbar = true;

            var title = new Label();
            title.Text = "首次启动需要解压，请稍候";
            title.Font = new Font("Microsoft YaHei UI", 11F, FontStyle.Bold);
            title.ForeColor = ForeColor;
            title.AutoSize = false;
            title.SetBounds(20, 18, 380, 26);
            Controls.Add(title);

            _status = new Label();
            _status.Text = "正在准备文件…";
            _status.ForeColor = Color.FromArgb(160, 166, 180);
            _status.AutoSize = false;
            _status.SetBounds(20, 48, 380, 20);
            Controls.Add(_status);

            _bar = new ProgressBar();
            _bar.SetBounds(20, 74, 380, 8);
            _bar.Minimum = 0;
            _bar.Maximum = 100;
            _bar.Style = ProgressBarStyle.Continuous;
            Controls.Add(_bar);

            var hint = new Label();
            hint.Text = "只需一次；之后启动很快";
            hint.ForeColor = Color.FromArgb(110, 116, 132);
            hint.AutoSize = false;
            hint.SetBounds(20, 92, 380, 20);
            Controls.Add(hint);
        }

        public void SetProgress(int percent, int done, int total)
        {
            if (percent < 0) percent = 0;
            if (percent > 100) percent = 100;
            _bar.Value = percent;
            _status.Text = "正在解压 " + done + " / " + total + " 个文件（" + percent + "%）";
            Application.DoEvents();
        }
    }
}
