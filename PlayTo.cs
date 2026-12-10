// PlayTo: play raw 16-bit 44.1 kHz stereo PCM to a specific Windows sound device (by name).
//   PlayTo.exe list
//   PlayTo.exe play <file.pcm> <part of device name>
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class PlayTo
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    struct WAVEOUTCAPS
    {
        public ushort wMid, wPid; public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szPname;
        public uint dwFormats; public ushort wChannels, wReserved1; public uint dwSupport;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct WAVEFORMATEX
    {
        public ushort wFormatTag, nChannels; public uint nSamplesPerSec, nAvgBytesPerSec;
        public ushort nBlockAlign, wBitsPerSample, cbSize;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct WAVEHDR
    {
        public IntPtr lpData; public uint dwBufferLength, dwBytesRecorded; public IntPtr dwUser;
        public uint dwFlags, dwLoops; public IntPtr lpNext, reserved;
    }
    [DllImport("winmm.dll")] static extern uint waveOutGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Auto)] static extern int waveOutGetDevCaps(UIntPtr id, ref WAVEOUTCAPS caps, int size);
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr hwo, UIntPtr id, ref WAVEFORMATEX fmt, IntPtr cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr hwo, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr hwo, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr hwo, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr hwo);

    static int Main(string[] args)
    {
        uint n = waveOutGetNumDevs();
        if (args.Length == 0 || args[0] == "list")
        {
            for (uint i = 0; i < n; i++) { var c = new WAVEOUTCAPS(); waveOutGetDevCaps((UIntPtr)i, ref c, Marshal.SizeOf(c)); Console.WriteLine(i + ": " + c.szPname + " (" + c.wChannels + " ch)"); }
            return 0;
        }
        string file = args[1], want = args[2];
        int dev = -1; string name = "";
        for (uint i = 0; i < n; i++)
        {
            var c = new WAVEOUTCAPS(); waveOutGetDevCaps((UIntPtr)i, ref c, Marshal.SizeOf(c));
            if (c.szPname.IndexOf(want, StringComparison.OrdinalIgnoreCase) >= 0) { dev = (int)i; name = c.szPname; break; }
        }
        if (dev < 0) { Console.WriteLine("device not found: " + want); return 2; }

        byte[] data = File.ReadAllBytes(file);
        var fmt = new WAVEFORMATEX { wFormatTag = 1, nChannels = 2, nSamplesPerSec = 44100, wBitsPerSample = 16, nBlockAlign = 4, nAvgBytesPerSec = 44100 * 4 };
        IntPtr hwo;
        int r = waveOutOpen(out hwo, (UIntPtr)(uint)dev, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
        if (r != 0) { Console.WriteLine("waveOutOpen failed, error " + r + " on " + name); return 3; }

        GCHandle buf = GCHandle.Alloc(data, GCHandleType.Pinned);
        var hdr = new WAVEHDR { lpData = buf.AddrOfPinnedObject(), dwBufferLength = (uint)data.Length };
        IntPtr pHdr = Marshal.AllocHGlobal(Marshal.SizeOf(hdr));
        Marshal.StructureToPtr(hdr, pHdr, false);
        waveOutPrepareHeader(hwo, pHdr, Marshal.SizeOf(hdr));
        r = waveOutWrite(hwo, pHdr, Marshal.SizeOf(hdr));
        Console.WriteLine("playing " + (data.Length / 176400.0).ToString("0.0") + " s on: " + name + (r == 0 ? "" : "  (write error " + r + ")"));
        // WHDR_DONE = 1
        while ((((WAVEHDR)Marshal.PtrToStructure(pHdr, typeof(WAVEHDR))).dwFlags & 1) == 0) Thread.Sleep(50);
        waveOutUnprepareHeader(hwo, pHdr, Marshal.SizeOf(hdr));
        waveOutClose(hwo);
        Marshal.FreeHGlobal(pHdr); buf.Free();
        Console.WriteLine("finished");
        return r == 0 ? 0 : 4;
    }
}
