// MidiMon: record MIDI messages from devices whose name contains a given text.
//   MidiMon.exe list
//   MidiMon.exe listen <part of device name> <seconds>
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

static class MidiMon
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    struct MIDIINCAPS
    {
        public ushort wMid, wPid; public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szPname;
        public uint dwSupport;
    }
    delegate void MidiInProc(IntPtr h, uint msg, IntPtr inst, IntPtr p1, IntPtr p2);
    [DllImport("winmm.dll")] static extern uint midiInGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Auto)] static extern int midiInGetDevCaps(UIntPtr id, ref MIDIINCAPS caps, int size);
    [DllImport("winmm.dll")] static extern int midiInOpen(out IntPtr h, uint id, MidiInProc cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")] static extern int midiInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int midiInStop(IntPtr h);
    [DllImport("winmm.dll")] static extern int midiInClose(IntPtr h);

    const uint MIM_DATA = 0x3C3, CALLBACK_FUNCTION = 0x30000;
    static readonly object Lock = new object();
    static readonly Dictionary<string, int[]> Seen = new Dictionary<string, int[]>(); // key -> [count, min, max]
    static int total;
    static MidiInProc keepAlive; // keep the callback from being garbage-collected

    static string Kind(int status)
    {
        switch (status & 0xF0)
        {
            case 0x80: return "Note off (button)";
            case 0x90: return "Note on (button)";
            case 0xB0: return "Control change (knob/fader/jog)";
            case 0xE0: return "Pitch bend (tempo slider)";
            default: return "Other 0x" + (status & 0xF0).ToString("X2");
        }
    }

    static void OnMidi(IntPtr h, uint msg, IntPtr inst, IntPtr p1, IntPtr p2)
    {
        if (msg != MIM_DATA) return;
        int d = p1.ToInt32();
        int status = d & 0xFF, d1 = (d >> 8) & 0x7F, d2 = (d >> 16) & 0x7F;
        string port = "port " + inst.ToInt32();
        string key = port + " | ch " + ((status & 0x0F) + 1) + " | " + Kind(status) + " #" + d1;
        lock (Lock)
        {
            total++;
            int[] s;
            if (!Seen.TryGetValue(key, out s)) { s = new[] { 0, 127, 0 }; Seen[key] = s; Console.WriteLine("  new control: " + key + "  value " + d2); }
            s[0]++; s[1] = Math.Min(s[1], d2); s[2] = Math.Max(s[2], d2);
        }
    }

    static int Main(string[] args)
    {
        uint n = midiInGetNumDevs();
        var names = new List<string>();
        for (uint i = 0; i < n; i++) { var c = new MIDIINCAPS(); midiInGetDevCaps((UIntPtr)i, ref c, Marshal.SizeOf(c)); names.Add(c.szPname); }
        if (args.Length == 0 || args[0] == "list") { for (int i = 0; i < names.Count; i++) Console.WriteLine(i + ": " + names[i]); return 0; }

        string want = args[1]; int seconds = int.Parse(args[2]);
        keepAlive = OnMidi;
        var handles = new List<IntPtr>();
        for (int i = 0; i < names.Count; i++)
        {
            if (names[i].IndexOf(want, StringComparison.OrdinalIgnoreCase) < 0) continue;
            IntPtr h;
            int r = midiInOpen(out h, (uint)i, keepAlive, (IntPtr)i, CALLBACK_FUNCTION);
            if (r != 0) { Console.WriteLine("could not open " + names[i] + " (error " + r + ", maybe another app is using it)"); continue; }
            midiInStart(h); handles.Add(h);
            Console.WriteLine("listening on port " + i + ": " + names[i]);
        }
        if (handles.Count == 0) { Console.WriteLine("no MIDI input opened"); return 2; }

        Thread.Sleep(seconds * 1000);
        foreach (var h in handles) { midiInStop(h); midiInClose(h); }

        Console.WriteLine();
        Console.WriteLine("total messages: " + total + ", different controls: " + Seen.Count);
        foreach (var kv in Seen) Console.WriteLine("  " + kv.Key + "  x" + kv.Value[0] + "  values " + kv.Value[1] + "-" + kv.Value[2]);
        return 0;
    }
}
