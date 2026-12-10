// Song Finder: search the yt-to-mp3 music library by BPM (exact or range), Camelot key, or both.
// Build (no install needed, uses the C# compiler that ships with Windows):
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /out:"Song Finder.exe"
//     /r:System.Windows.Forms.dll /r:System.Drawing.dll SongFinder.cs
// Written for C# 5 (that compiler's language version).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Song Finder")]
[assembly: System.Reflection.AssemblyProduct("yt-to-mp3 Song Finder")]

class Song
{
    public string Key;     // Camelot code, e.g. "8A"; "" if unknown
    public int Bpm;        // 0 if unknown
    public string Title;
    public string FilePath;
}

static class Library
{
    // "8A - 144 BPM - Title"
    static readonly Regex Prefixed = new Regex(@"^(?<key>(1[0-2]|[1-9])[AB]) - (?<bpm>\d{2,3}) BPM - (?<title>.+)$", RegexOptions.IgnoreCase);
    // "8A - Title" (BPM not detected)
    static readonly Regex KeyOnly = new Regex(@"^(?<key>(1[0-2]|[1-9])[AB]) - (?<title>.+)$", RegexOptions.IgnoreCase);
    // older naming: "Title [144 BPM]"
    static readonly Regex Bracket = new Regex(@"\s*\[(?<bpm>\d{2,3}) BPM\]", RegexOptions.IgnoreCase);
    static readonly Regex KeyName = new Regex(@"^(1[0-2]|[1-9])[AB]$", RegexOptions.IgnoreCase);

    public static readonly string[] Extensions = { ".mp3", ".m4a", ".wav", ".flac", ".aiff", ".ogg" };

    public static Song Parse(string file)
    {
        var s = new Song { FilePath = file, Key = "", Bpm = 0 };
        string name = Path.GetFileNameWithoutExtension(file);
        Match m = Prefixed.Match(name);
        if (m.Success)
        {
            s.Key = m.Groups["key"].Value.ToUpperInvariant();
            s.Bpm = int.Parse(m.Groups["bpm"].Value);
            s.Title = m.Groups["title"].Value;
            return s;
        }
        m = KeyOnly.Match(name);
        if (m.Success)
        {
            s.Key = m.Groups["key"].Value.ToUpperInvariant();
            s.Title = m.Groups["title"].Value;
            return s;
        }
        m = Bracket.Match(name);
        if (m.Success)
        {
            s.Bpm = int.Parse(m.Groups["bpm"].Value);
            name = Bracket.Replace(name, "");
        }
        s.Title = name.Trim();
        // Older files: the key is the folder they're in.
        string folder = Path.GetFileName(Path.GetDirectoryName(file) ?? "");
        if (KeyName.IsMatch(folder)) s.Key = folder.ToUpperInvariant();
        return s;
    }

    public static List<Song> Load(string root)
    {
        var list = new List<Song>();
        if (!Directory.Exists(root)) return list;
        foreach (string f in Directory.EnumerateFiles(root, "*.*", SearchOption.AllDirectories))
        {
            if (Extensions.Contains(Path.GetExtension(f).ToLowerInvariant())) list.Add(Parse(f));
        }
        return list;
    }

    /// Keys that mix well with `key`: same key, ±1 on the wheel (same letter), same number other letter.
    public static HashSet<string> Compatible(string key)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int n = int.Parse(key.Substring(0, key.Length - 1));
        char l = char.ToUpperInvariant(key[key.Length - 1]);
        set.Add(n + "" + l);
        set.Add((n % 12 + 1) + "" + l);
        set.Add(((n + 10) % 12 + 1) + "" + l);
        set.Add(n + "" + (l == 'A' ? 'B' : 'A'));
        return set;
    }

    /// Filter: key ("" = any), compatible keys, BPM min/max (0 = not set), text.
    public static List<Song> Filter(List<Song> songs, string key, bool compatible, int bpmMin, int bpmMax, string text)
    {
        HashSet<string> keys = null;
        if (key != "") keys = compatible ? Compatible(key) : new HashSet<string>(StringComparer.OrdinalIgnoreCase) { key };
        bool bpmFilter = bpmMin > 0 || bpmMax > 0;
        int lo = bpmMin > 0 ? bpmMin : 0;
        int hi = bpmMax > 0 ? bpmMax : (bpmMin > 0 ? bpmMin : int.MaxValue); // only "from" filled = exact BPM
        if (hi < lo) { int t = lo; lo = hi; hi = t; }
        string q = (text ?? "").Trim();

        return songs.Where(s =>
            (keys == null || keys.Contains(s.Key)) &&
            (!bpmFilter || (s.Bpm > 0 && s.Bpm >= lo && s.Bpm <= hi)) &&
            (q == "" || s.Title.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0)
        ).ToList();
    }
}

class FinderForm : Form
{
    string root;
    List<Song> songs = new List<Song>();
    ComboBox keyBox;
    CheckBox compatBox;
    TextBox bpmMin, bpmMax, textBox;
    ListView list;
    Label status, folderLabel;
    int sortColumn = 1;
    bool sortAsc = true;

    static readonly string[] Keys = {
        "Any key",
        "1A","2A","3A","4A","5A","6A","7A","8A","9A","10A","11A","12A",
        "1B","2B","3B","4B","5B","6B","7B","8B","9B","10B","11B","12B" };

    public FinderForm(string rootFolder)
    {
        root = rootFolder;
        Text = "Song Finder";
        Font = new Font("Segoe UI", 10f);
        AutoScaleMode = AutoScaleMode.Font;
        ClientSize = new Size(860, 600);
        MinimumSize = new Size(640, 400);
        StartPosition = FormStartPosition.CenterScreen;

        // ---- filters ----
        var filters = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(10, 10, 10, 4), WrapContents = true };

        filters.Controls.Add(MakeLabel("Key:"));
        keyBox = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 100 };
        keyBox.Items.AddRange(Keys);
        keyBox.SelectedIndex = 0;
        keyBox.SelectedIndexChanged += delegate { Apply(); };
        filters.Controls.Add(keyBox);

        compatBox = new CheckBox { Text = "+ compatible keys", AutoSize = true, Margin = new Padding(6, 6, 18, 0) };
        compatBox.CheckedChanged += delegate { Apply(); };
        filters.Controls.Add(compatBox);

        filters.Controls.Add(MakeLabel("BPM:"));
        bpmMin = new TextBox { Width = 55 };
        filters.Controls.Add(bpmMin);
        filters.Controls.Add(MakeLabel("to"));
        bpmMax = new TextBox { Width = 55 };
        filters.Controls.Add(bpmMax);
        foreach (var tb in new[] { bpmMin, bpmMax })
        {
            tb.KeyPress += (s, e) => { if (!char.IsDigit(e.KeyChar) && !char.IsControl(e.KeyChar)) e.Handled = true; };
            tb.TextChanged += delegate { Apply(); };
        }

        filters.Controls.Add(MakeLabel("   Title:"));
        textBox = new TextBox { Width = 170 };
        textBox.TextChanged += delegate { Apply(); };
        filters.Controls.Add(textBox);

        var clear = new Button { Text = "Clear", AutoSize = true, Margin = new Padding(10, 2, 0, 0) };
        clear.Click += delegate
        {
            keyBox.SelectedIndex = 0; compatBox.Checked = false;
            bpmMin.Text = ""; bpmMax.Text = ""; textBox.Text = "";
        };
        filters.Controls.Add(clear);

        var hint = new Label
        {
            Dock = DockStyle.Top, AutoSize = false, Height = 22, Padding = new Padding(12, 0, 0, 0),
            ForeColor = SystemColors.GrayText,
            Text = "BPM: fill only the first box for an exact BPM, or both for a range. Double-click a song to play it, or drag it into your DJ software."
        };

        // ---- results ----
        list = new ListView
        {
            Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, GridLines = false,
            HideSelection = false, MultiSelect = true
        };
        list.Columns.Add("Key", 70);
        list.Columns.Add("BPM", 70, HorizontalAlignment.Right);
        list.Columns.Add("Title", 620);
        list.ColumnClick += (s, e) =>
        {
            if (e.Column == sortColumn) sortAsc = !sortAsc; else { sortColumn = e.Column; sortAsc = true; }
            Apply();
        };
        list.DoubleClick += delegate { PlaySelected(); };
        list.KeyDown += (s, e) => { if (e.KeyCode == Keys_Enter()) PlaySelected(); };
        list.ItemDrag += (s, e) =>
        {
            var files = SelectedSongs().Select(x => x.FilePath).ToArray();
            if (files.Length > 0) list.DoDragDrop(new DataObject(DataFormats.FileDrop, files), DragDropEffects.Copy);
        };
        var menu = new ContextMenuStrip();
        menu.Items.Add("Play", null, delegate { PlaySelected(); });
        menu.Items.Add("Show in folder", null, delegate { ShowInFolder(); });
        list.ContextMenuStrip = menu;

        // ---- bottom bar ----
        var bottom = new Panel { Dock = DockStyle.Bottom, Height = 38, Padding = new Padding(10, 6, 10, 6) };
        status = new Label { Dock = DockStyle.Left, AutoSize = true, TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(0, 4, 0, 0) };
        var refresh = new Button { Text = "Refresh", Dock = DockStyle.Right, Width = 90 };
        refresh.Click += delegate { LoadLibrary(); };
        var change = new Button { Text = "Change folder...", Dock = DockStyle.Right, Width = 140 };
        change.Click += delegate { ChooseFolder(); };
        folderLabel = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleRight, ForeColor = SystemColors.GrayText, AutoEllipsis = true };
        bottom.Controls.Add(folderLabel);
        bottom.Controls.Add(status);
        bottom.Controls.Add(change);
        bottom.Controls.Add(refresh);

        Controls.Add(list);
        Controls.Add(hint);
        Controls.Add(filters);
        Controls.Add(bottom);

        Shown += delegate { LoadLibrary(); };
        Activated += delegate { if (songs.Count == 0 && Directory.Exists(root)) LoadLibrary(); };
    }

    static Keys Keys_Enter() { return System.Windows.Forms.Keys.Enter; }

    static Label MakeLabel(string text)
    {
        return new Label { Text = text, AutoSize = true, Margin = new Padding(4, 6, 4, 0) };
    }

    static int ParseInt(string s)
    {
        int v;
        return int.TryParse((s ?? "").Trim(), out v) ? v : 0;
    }

    void LoadLibrary()
    {
        if (!Directory.Exists(root))
        {
            folderLabel.Text = "";
            status.Text = "Music folder not found. Click \"Change folder...\".";
            songs = new List<Song>();
            list.Items.Clear();
            return;
        }
        Cursor = Cursors.WaitCursor;
        songs = Library.Load(root);
        Cursor = Cursors.Default;
        folderLabel.Text = root;
        Apply();
    }

    void ChooseFolder()
    {
        using (var dlg = new FolderBrowserDialog { Description = "Choose your music folder", SelectedPath = Directory.Exists(root) ? root : "" })
        {
            if (dlg.ShowDialog(this) == DialogResult.OK) { root = dlg.SelectedPath; LoadLibrary(); }
        }
    }

    void Apply()
    {
        string key = keyBox.SelectedIndex > 0 ? (string)keyBox.SelectedItem : "";
        var result = Library.Filter(songs, key, compatBox.Checked, ParseInt(bpmMin.Text), ParseInt(bpmMax.Text), textBox.Text);
        compatBox.Enabled = key != "";

        Func<Song, object> sel;
        if (sortColumn == 0) sel = s => KeySortValue(s.Key);
        else if (sortColumn == 1) sel = s => s.Bpm == 0 ? int.MaxValue : s.Bpm;
        else sel = s => s.Title.ToLowerInvariant();
        IOrderedEnumerable<Song> ordered = sortAsc ? result.OrderBy(sel) : result.OrderByDescending(sel);
        result = ordered.ThenBy(s => s.Title, StringComparer.OrdinalIgnoreCase).ToList();

        list.BeginUpdate();
        list.Items.Clear();
        foreach (var s in result)
        {
            var item = new ListViewItem(new[] { s.Key == "" ? "?" : s.Key, s.Bpm > 0 ? s.Bpm.ToString() : "?", s.Title });
            item.Tag = s;
            list.Items.Add(item);
        }
        list.EndUpdate();

        string extra = key != "" && compatBox.Checked ? "  (keys: " + string.Join(", ", Library.Compatible(key).OrderBy(KeySortValue)) + ")" : "";
        status.Text = result.Count + " of " + songs.Count + " songs" + extra;
    }

    static int KeySortValue(string key)
    {
        if (string.IsNullOrEmpty(key)) return 999;
        int n = int.Parse(key.Substring(0, key.Length - 1));
        return n * 2 + (key.EndsWith("B", StringComparison.OrdinalIgnoreCase) ? 1 : 0);
    }

    List<Song> SelectedSongs()
    {
        return list.SelectedItems.Cast<ListViewItem>().Select(i => (Song)i.Tag).ToList();
    }

    void PlaySelected()
    {
        var s = SelectedSongs().FirstOrDefault();
        if (s == null) return;
        try { Process.Start(new ProcessStartInfo(s.FilePath) { UseShellExecute = true }); }
        catch (Exception ex) { MessageBox.Show(this, "Couldn't play the file:\n" + ex.Message, "Song Finder"); }
    }

    void ShowInFolder()
    {
        var s = SelectedSongs().FirstOrDefault();
        if (s == null) return;
        Process.Start("explorer.exe", "/select,\"" + s.FilePath + "\"");
    }
}

static class Program
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static string DefaultRoot()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "yt-to-mp3");
    }

    [STAThread]
    static int Main(string[] args)
    {
        // Self-test for development: SongFinder.exe --selftest <folder> <outfile>
        if (args.Length >= 3 && args[0] == "--selftest") return SelfTest(args[1], args[2]);

        try { SetProcessDPIAware(); } catch { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new FinderForm(args.Length > 0 ? args[0] : DefaultRoot()));
        return 0;
    }

    static int SelfTest(string root, string outFile)
    {
        var sb = new StringBuilder();
        var songs = Library.Load(root);
        sb.AppendLine("loaded: " + songs.Count);
        foreach (var s in songs) sb.AppendLine(string.Format("  [{0}] [{1}] {2}", s.Key, s.Bpm, s.Title));
        Action<string, List<Song>> show = (label, r) =>
            sb.AppendLine(label + " -> " + r.Count + ": " + string.Join(" | ", r.Select(x => x.Key + "/" + x.Bpm)));
        show("key 8B", Library.Filter(songs, "8B", false, 0, 0, ""));
        show("key 8B + compatible", Library.Filter(songs, "8B", true, 0, 0, ""));
        show("bpm exact 134", Library.Filter(songs, "", false, 134, 0, ""));
        show("bpm 80-100", Library.Filter(songs, "", false, 80, 100, ""));
        show("bpm 140-80 (reversed)", Library.Filter(songs, "", false, 140, 80, ""));
        show("key 8A + bpm 85-95", Library.Filter(songs, "8A", false, 85, 95, ""));
        show("title 'ivort'", Library.Filter(songs, "", false, 0, 0, "ivort"));
        sb.AppendLine("compatible 12A: " + string.Join(",", Library.Compatible("12A")));
        sb.AppendLine("compatible 1B: " + string.Join(",", Library.Compatible("1B")));
        File.WriteAllText(outFile, sb.ToString());
        return 0;
    }
}
