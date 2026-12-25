// Draws host/icon.ico, the same picture as app/icon.svg.
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

static class Icon
{
    static GraphicsPath Round(float x, float y, float w, float h, float r)
    {
        var p = new GraphicsPath();
        p.AddArc(x, y, 2 * r, 2 * r, 180, 90); p.AddArc(x + w - 2 * r, y, 2 * r, 2 * r, 270, 90);
        p.AddArc(x + w - 2 * r, y + h - 2 * r, 2 * r, 2 * r, 0, 90); p.AddArc(x, y + h - 2 * r, 2 * r, 2 * r, 90, 90);
        p.CloseFigure();
        return p;
    }

    static byte[] Draw(int size)
    {
        using (var image = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(image))
        using (var file = new MemoryStream())
        {
            g.SmoothingMode = SmoothingMode.AntiAlias; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.ScaleTransform(size / 64f, size / 64f);
            using (var blue = new SolidBrush(Color.FromArgb(0x23, 0x40, 0xE8)))
            using (var orange = new SolidBrush(Color.FromArgb(0xFF, 0x6B, 0x2C)))
            using (var black = new SolidBrush(Color.FromArgb(0x0B, 0x0D, 0x12)))
            {
                g.FillPath(blue, Round(0, 0, 64, 64, 12));
                g.FillEllipse(orange, 9.4f, 28.4f, 9.2f, 9.2f); g.FillEllipse(orange, 45.4f, 28.4f, 9.2f, 9.2f);
                g.FillPath(Brushes.White, Round(14, 9, 36, 47, 17.9f));
                g.FillPath(black, Round(17.5f, 22, 29, 21, 9));
                g.FillPath(Brushes.White, Round(24, 27, 4.6f, 9, 2.3f)); g.FillPath(Brushes.White, Round(35.4f, 27, 4.6f, 9, 2.3f));
            }
            image.Save(file, ImageFormat.Png);
            return file.ToArray();
        }
    }

    static void Main(string[] args)
    {
        int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 128, 256 };
        using (var w = new BinaryWriter(File.Create(args[0])))
        {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            var pictures = new byte[sizes.Length][];
            int at = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                pictures[i] = Draw(sizes[i]);
                w.Write((byte)(sizes[i] % 256)); w.Write((byte)(sizes[i] % 256)); w.Write((short)0); w.Write((short)1); w.Write((short)32);
                w.Write(pictures[i].Length); w.Write(at);
                at += pictures[i].Length;
            }
            foreach (var p in pictures) w.Write(p);
        }
    }
}
