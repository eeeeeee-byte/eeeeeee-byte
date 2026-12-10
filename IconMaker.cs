// Draws the DJ Deck icon (a turntable in the app's colors) and saves it as a multi-size .ico and a preview .png.
//   IconMaker.exe <out.ico> <preview.png>
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

static class IconMaker
{
    static Color C(string hex) { return ColorTranslator.FromHtml(hex); }

    static Bitmap Draw(int s)
    {
        var bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);
            float f = s / 256f;

            // rounded square base
            using (var path = Rounded(new RectangleF(8 * f, 8 * f, 240 * f, 240 * f), 46 * f))
            using (var br = new LinearGradientBrush(new PointF(0, 0), new PointF(0, s), C("#1d2333"), C("#0b0d12")))
                g.FillPath(br, path);

            // platter
            var cx = 118 * f; var cy = 132 * f; var r = 92 * f;
            using (var br = new SolidBrush(C("#07080b"))) g.FillEllipse(br, cx - r, cy - r, 2 * r, 2 * r);
            using (var pen = new Pen(C("#4cc2ff"), Math.Max(1.5f, 9 * f))) g.DrawEllipse(pen, cx - r, cy - r, 2 * r, 2 * r);
            if (s >= 48)
                using (var pen = new Pen(Color.FromArgb(70, 255, 255, 255), Math.Max(1f, 2 * f)))
                    for (float gr = 30; gr <= 76; gr += 12) g.DrawEllipse(pen, cx - gr * f, cy - gr * f, 2 * gr * f, 2 * gr * f);
            // label + spindle
            var lr = 26 * f;
            using (var br = new SolidBrush(C("#ff8a3d"))) g.FillEllipse(br, cx - lr, cy - lr, 2 * lr, 2 * lr);
            var sr = Math.Max(1.2f, 6 * f);
            using (var br = new SolidBrush(C("#0b0d12"))) g.FillEllipse(br, cx - sr, cy - sr, 2 * sr, 2 * sr);
            // position marker on the platter edge (like the app's jog wheels)
            using (var pen = new Pen(C("#4cc2ff"), Math.Max(1.5f, 8 * f)) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                g.DrawLine(pen, cx, cy - r + 14 * f, cx, cy - r + 40 * f);

            // tone arm
            using (var pen = new Pen(C("#e8ebf1"), Math.Max(1.5f, 10 * f)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                g.DrawLines(pen, new[] { new PointF(214 * f, 40 * f), new PointF(214 * f, 150 * f), new PointF(168 * f, 196 * f) });
            var pr = 15 * f;
            using (var br = new SolidBrush(C("#e8ebf1"))) g.FillEllipse(br, 214 * f - pr, 40 * f - pr, 2 * pr, 2 * pr);
            using (var br = new SolidBrush(C("#f5c542"))) g.FillRectangle(br, 156 * f, 190 * f, 22 * f, 14 * f);
        }
        return bmp;
    }

    static GraphicsPath Rounded(RectangleF r, float rad)
    {
        var p = new GraphicsPath(); float d = rad * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure(); return p;
    }

    static int Main(string[] args)
    {
        int[] sizes = { 16, 24, 32, 48, 64, 128, 256 };
        var pngs = new List<byte[]>();
        foreach (var s in sizes)
            using (var bmp = Draw(s)) using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); pngs.Add(ms.ToArray()); }

        using (var fs = File.Create(args[0])) using (var w = new BinaryWriter(fs))
        {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                w.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i])); w.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i]));
                w.Write((byte)0); w.Write((byte)0); w.Write((short)1); w.Write((short)32);
                w.Write(pngs[i].Length); w.Write(offset); offset += pngs[i].Length;
            }
            foreach (var p in pngs) w.Write(p);
        }
        using (var bmp = Draw(256)) bmp.Save(args[1], ImageFormat.Png);
        Console.WriteLine("icon written: " + args[0]);
        return 0;
    }
}
